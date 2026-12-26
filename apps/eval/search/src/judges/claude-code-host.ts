import { randomUUID } from 'node:crypto';
import { addAbortListener, once } from 'node:events';
import { readFile } from 'node:fs/promises';
import {
  type IncomingMessage,
  type ServerResponse,
  createServer,
} from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { Readable } from 'node:stream';
import { json } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';

import {
  type Clock,
  Cond,
  Future,
  Latch,
  RefCount,
  timeout,
  untilAborted,
} from '@zukhruf/async';
import { TemporaryFiles, isErrno } from '@zukhruf/fs';
import { Command, type Process } from '@zukhruf/process';
import { z } from 'zod';

// With an open stdin and no prompt, the session does only what its mod does.
const SESSION = [
  '-p',
  '--input-format',
  'stream-json',
  '--output-format',
  'stream-json',
  '--verbose',
  '--strict-mcp-config',
  '--no-session-persistence',
  // The user's settings can name a proxy, such as claude-pool, that answers
  // with another login. They win over the environment, and this wins over them.
  '--settings',
  JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'https://api.anthropic.com' } }),
  '--plugin-dir',
  fileURLToPath(new URL('../../plan-mod/', import.meta.url)),
];

// Claude Code would spend each of these in place of the plan login.
const OTHER_CREDENTIALS = {
  ANTHROPIC_API_KEY: undefined,
  ANTHROPIC_AUTH_TOKEN: undefined,
  CLAUDE_CODE_USE_BEDROCK: undefined,
  CLAUDE_CODE_USE_VERTEX: undefined,
  CLAUDE_CODE_USE_FOUNDRY: undefined,
};

const SILENCE_LIMIT = 60_000;
// Claude Code ends a fetch of a mod after ten minutes.
const IDLE_POLL = 300_000;

/** The answer to the control request that `accountInfo()` of the Agent SDK sends. */
const initialized = z.object({
  type: z.literal('control_response'),
  response: z.discriminatedUnion('subtype', [
    z.object({
      subtype: z.literal('success'),
      response: z.object({
        account: z.object({
          subscriptionType: z.string().optional(),
          tokenSource: z.string().optional(),
          apiKeySource: z.string().optional(),
          apiProvider: z.string().optional(),
        }),
      }),
    }),
    z.object({ subtype: z.literal('error'), error: z.string() }),
  ]),
});

// Claude Code names a subscription only for a claude.ai login that it spends,
// and names no token source for that login.
const planLogin = z.object({
  subscriptionType: z.string().min(1),
  tokenSource: z.undefined().optional(),
  apiProvider: z.literal('firstParty'),
  apiKeySource: z.literal('none').optional(),
});

/** What Claude Code records of the login that it is signed in with. */
const loginRecord = z.object({
  oauthAccount: z.object({ hasExtraUsageEnabled: z.boolean() }),
});

type Session = Process<'pipe', 'stream', 'inherit'>;
type Call = { readonly id: string; readonly ask: unknown };

/**
 * One Claude Code session, whose mod in `plan-mod/` fetches each request from a
 * socket here and posts the reply back. It starts at the first request and
 * ends with its disposal, or with this process, also when that is killed. An
 * idle session does not keep this process alive. It talks to Anthropic with
 * this machine's own login, and does not start unless the record of that login
 * says that paid extra usage is off. A session that spends another credential
 * than the plan login, or that asks for no request for a minute, is ended. One
 * that ended, or did not start, is not started again: each later request
 * rejects with the reason.
 */
export class ClaudeCodeHost implements AsyncDisposable {
  readonly #env: NodeJS.ProcessEnv;
  readonly #clock: Clock;
  readonly #resources = new AsyncDisposableStack();
  readonly #ended = new AbortController();
  readonly #needed = new Latch();
  readonly #arrived = new Cond();
  readonly #replies = new Map<string, Future<unknown>>();
  #waiting: ReadonlySet<Call> = new Set();
  // Empty until the session runs.
  #pollDeadline: Disposable = new DisposableStack();
  readonly #openPolls = new RefCount({
    ref: () => {
      this.#pollDeadline[Symbol.dispose]();
    },
    unref: () => {
      this.#expectPoll();
    },
  });
  readonly #session = Future.run(async () => {
    await this.#needed.wait();
    try {
      return await this.#start();
    } catch (error) {
      this.#ended.abort(error);
      throw error;
    }
  });

  /** `env` is the environment of the session, less every credential but the plan login. */
  constructor(env: NodeJS.ProcessEnv, clock: Clock) {
    this.#env = env;
    this.#clock = clock;
  }

  /** What the mod replies to `ask`. The caller proves its shape. */
  async ask(ask: unknown, signal: AbortSignal | undefined): Promise<unknown> {
    const stop = AbortSignal.any(
      [this.#ended.signal, signal].filter((each) => each !== undefined),
    );
    stop.throwIfAborted();
    this.#needed.open();
    const session = await untilAborted(this.#session.wait(), stop);
    using _work = session.hold();
    const call = { id: randomUUID(), ask };
    const reply = new Future<unknown>();
    this.#replies.set(call.id, reply);
    this.#waiting = new Set([...this.#waiting, call]);
    this.#arrived.broadcast();
    try {
      return await untilAborted(reply.wait(), stop);
    } finally {
      this.#withdraw(call);
      this.#replies.delete(call.id);
    }
  }

  async [Symbol.asyncDispose]() {
    this.#ended.abort(new Error('The Claude Code session was stopped'));
    // A start under way still adds to the resources.
    this.#needed.open();
    await Promise.allSettled([this.#session.wait()]);
    await this.#resources.disposeAsync();
  }

  async #start() {
    this.#ended.signal.throwIfAborted();
    await this.#proveNoExtraUsage();
    // The folder is private to this user, so nobody else can connect. As the
    // working folder, it also keeps the settings of a project out.
    const folder = this.#resources.use(
      await new TemporaryFiles().directory('claude-plan-'),
    );
    const socket = join(folder.path, 'socket');
    const server = this.#resources.use(
      createServer((request, response) => {
        if (request.method === 'GET') void this.#answerPoll(response);
        else this.#takeMessage(request, response);
      }),
    );
    server.on('connection', (connection) => {
      connection.unref();
    });
    server.listen(socket);
    await once(server, 'listening');
    server.unref();

    const claude = this.#resources.use(
      await new Command('claude', SESSION, {
        cwd: folder.path,
        env: { ...this.#env, ...OTHER_CREDENTIALS, CLAUDE_PLAN_SOCKET: socket },
        clock: this.#clock,
      }).start({
        stdout: 'stream',
        stderr: 'inherit',
        signal: this.#ended.signal,
      }),
    );
    void claude.exited.then(async () => {
      // The exit can be heard before the last lines of stdout, which can say why
      // Claude Code ended. The stop waits for them, and when a child that Claude
      // Code left behind holds stdout, at most the default grace of the Command.
      const { signal, exitCode } = await claude.stop();
      this.#ended.abort(
        new Error(`Claude Code ended (${String(signal ?? exitCode)})`),
      );
    });

    const session = new RefCount(claude);
    using _start = session.hold();
    this.#expectPoll();
    await this.#provePlanLogin(claude);
    return session;
  }

  /** With paid extra usage on, a call past the limit of the plan is billed. */
  async #proveNoExtraUsage() {
    const path = join(
      this.#env['CLAUDE_CONFIG_DIR'] ?? this.#env['HOME'] ?? homedir(),
      '.claude.json',
    );
    const { oauthAccount } = await this.#loginRecord(path);
    if (oauthAccount.hasExtraUsageEnabled)
      throw new Error(
        `The Claude login of this machine has paid extra usage on (${path}): a run past the plan limit would be billed. Switch it off at https://claude.ai/settings/usage, then sign in again with "claude auth login".`,
      );
  }

  async #loginRecord(path: string): Promise<z.infer<typeof loginRecord>> {
    // Without the error of the parser, which quotes the private file.
    const unknown = (why: string) =>
      new Error(
        `Cannot tell whether the Claude login of this machine has paid extra usage on: ${path} ${why}. Sign in with "claude auth login".`,
      );
    try {
      return loginRecord.parse(JSON.parse(await readFile(path, 'utf8')));
    } catch (error) {
      if (isErrno(error, 'ENOENT')) throw unknown('is missing');
      if (error instanceof SyntaxError) throw unknown('is not JSON');
      if (error instanceof z.ZodError) throw unknown('does not say');
      throw error;
    }
  }

  async #provePlanLogin({ stdin, stdout }: Session) {
    using _limit = this.#deadline('did not say which credential it spends');
    stdin.on('error', (error) => {
      // With EPIPE the session has ended, and its exit gives the reason.
      if (!isErrno(error, 'EPIPE')) this.#ended.abort(error);
    });
    stdin.write(
      `${JSON.stringify({
        type: 'control_request',
        request_id: randomUUID(),
        request: { subtype: 'initialize' },
      })}\n`,
    );
    const { response } = await untilAborted(
      this.#initialized(stdout),
      this.#ended.signal,
    );
    if (response.subtype === 'error')
      throw new Error(
        `Claude Code cannot say which credential it spends: ${response.error}`,
      );
    const { account } = response.response;
    if (!planLogin.safeParse(account).success)
      throw new Error(
        `Claude Code does not spend a Claude plan login: ${JSON.stringify(account)}`,
      );
  }

  async #initialized(stdout: Readable): Promise<z.infer<typeof initialized>> {
    for await (const line of createInterface({ input: stdout })) {
      const message = initialized.safeParse(JSON.parse(line));
      if (message.success) return message.data;
    }
    // The end of the session, or the deadline, gives the reason.
    return new Promise<never>(() => undefined);
  }

  /** Ends the session after a minute, unless it is disposed first. */
  #deadline(missed: string): Disposable {
    const limit = timeout(SILENCE_LIMIT, { clock: this.#clock });
    addAbortListener(limit.signal, () => {
      this.#ended.abort(
        new Error(`Claude Code ${missed} in ${SILENCE_LIMIT / 1000} seconds`),
      );
    });
    return limit;
  }

  #expectPoll() {
    this.#pollDeadline = this.#deadline(
      'runs, but its mod plan-mod asked for no request',
    );
  }

  async #answerPoll(response: ServerResponse) {
    using _open = this.#openPolls.hold();
    const closed = new AbortController();
    response.once('close', () => {
      closed.abort();
    });
    using idle = timeout(IDLE_POLL, { clock: this.#clock });
    let call: Call;
    try {
      call = await this.#next(AbortSignal.any([idle.signal, closed.signal]));
    } catch (error) {
      if (closed.signal.aborted) return;
      if (!idle.signal.aborted) throw error;
      response.writeHead(204).end();
      return;
    }
    response.write(JSON.stringify(call), (error) => {
      // The poll closed before the call was written, so no mod has the call.
      if (error && this.#replies.has(call.id)) {
        this.#waiting = new Set([call, ...this.#waiting]);
        this.#arrived.broadcast();
      }
    });
    response.end();
  }

  /** The call that waits longest, or the first one that arrives. */
  async #next(signal: AbortSignal): Promise<Call> {
    for (;;) {
      signal.throwIfAborted();
      const [call] = this.#waiting;
      if (call !== undefined) {
        this.#withdraw(call);
        return call;
      }
      await this.#arrived.wait({ signal });
    }
  }

  #withdraw(call: Call) {
    this.#waiting = this.#waiting.difference(new Set([call]));
  }

  /** Takes the reply to a call, or the reason why the mod gave up. */
  #takeMessage(request: IncomingMessage, response: ServerResponse) {
    request.once('end', () => {
      response.writeHead(204).end();
    });
    if (request.url === '/failed') {
      json(request).then(
        (reason) => {
          this.#ended.abort(
            new Error(`The mod plan-mod gave up: ${String(reason)}`),
          );
        },
        (error: unknown) => {
          this.#ended.abort(error);
        },
      );
      return;
    }
    const reply = this.#replies.get(request.url?.slice(1) ?? '');
    // The caller of an aborted request is gone.
    if (reply === undefined) request.resume();
    else
      json(request).then(
        (value) => {
          reply.resolve(value);
        },
        (error: unknown) => {
          reply.reject(error);
        },
      );
  }
}
