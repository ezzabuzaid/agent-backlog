import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import { readFileSync } from 'node:fs';
import { chmod, readFile } from 'node:fs/promises';
import { ServerResponse } from 'node:http';
import { delimiter, join } from 'node:path';

import {
  type AttachableClock,
  type WallClock,
  poll,
  timeout,
  untilAborted,
} from '@zukhruf/async';
import { type BatchResult, LocalBatch } from '@zukhruf/batch';
import { TemporaryFiles, isErrno } from '@zukhruf/fs';
import { Output } from 'ai';
import { z } from 'zod';

import { ClaudeCodeBatch } from '../judges/claude-code-batch.ts';
import { ClaudePlan } from '../judges/claude-plan.ts';

/**
 * How long, in real time, a test waits for something that a broken provider
 * never gives: then the wait fails and says what is missing. The whole test
 * file takes 5 seconds at a load of 150 on 32 cores, so a healthy wait never
 * comes near it, and the runner's own limit is ten times as long.
 */
const WAIT_LIMIT = 30_000;

const missed = (awaited: string) =>
  new Error(`Waited ${WAIT_LIMIT / 1000} seconds for ${awaited}`);

/** Settles as `outcome` does, or rejects when that takes too long. */
async function inTime<T>(
  outcome: Promise<T>,
  awaited: () => string,
): Promise<T> {
  // It does not keep the process alive, or a caller that ends too early, with
  // its request open, would look healthy.
  using limit = timeout(WAIT_LIMIT, { clock: globalThis });
  try {
    return await untilAborted(outcome, limit.signal);
  } catch (error) {
    throw error === limit.signal.reason ? missed(awaited()) : error;
  }
}

/** Resolves when `isTrue`, or rejects when that takes too long. */
async function eventually(
  isTrue: () => Promise<boolean>,
  {
    interval,
    signal,
    awaited,
  }: {
    readonly interval: number;
    readonly signal: AbortSignal;
    readonly awaited: () => string | Promise<string>;
  },
) {
  const isMet = await poll(async () => (await isTrue()) || undefined, {
    interval,
    clock: globalThis,
    signal,
    deadline: performance.now() + WAIT_LIMIT,
  });
  if (isMet === undefined) throw missed(await awaited());
}

/** The settings of a judge's request. */
export const settings = {
  maxOutputTokens: 4096,
  providerOptions: { anthropic: { effort: 'low' } },
  output: Output.object({
    schema: z.object({ rationale: z.string(), score: z.int() }),
  }),
};

/** A plan whose requests and whose disposal fail when they never settle. */
class PlanInTime extends ClaudePlan {
  override languageModel(modelId: string) {
    const model = super.languageModel(modelId);
    return {
      ...model,
      doGenerate: (options: Parameters<typeof model.doGenerate>[0]) =>
        inTime(
          Promise.resolve(model.doGenerate(options)),
          () => `the outcome of the request ${JSON.stringify(options.prompt)}`,
        ),
    };
  }

  override async [Symbol.asyncDispose]() {
    await inTime(
      super[Symbol.asyncDispose](),
      () => 'the disposal of the plan',
    );
  }
}

export const planOn = (
  env: NodeJS.ProcessEnv,
  clock: WallClock = globalThis,
): ClaudePlan => new PlanInTime({ env, clock });

/** A `ClaudeCodeBatch` whose host gets the environment `env`. */
export const batchIn = (env: NodeJS.ProcessEnv): typeof ClaudeCodeBatch =>
  class extends ClaudeCodeBatch {
    constructor(options: ConstructorParameters<typeof ClaudeCodeBatch>[0]) {
      super({ ...options, env });
    }
  };

function outcome(result: BatchResult): unknown {
  if (result.status !== 'succeeded') return result.error;
  const { output, outputError, finishReason, usage } = result;
  if (outputError === undefined) return output;
  return {
    ...outputError,
    finishReason,
    tokens: [usage.inputTokens, usage.outputTokens],
  };
}

/** Sends one request for each prompt, 8 at once, and gives what became of each. */
export async function send(plan: ClaudePlan, prompts: readonly string[]) {
  const { output, maxOutputTokens, providerOptions } = settings;
  const batch = new LocalBatch({
    provider: plan,
    model: 'claude-haiku-5-5',
    providerOptions,
    concurrency: 8,
  });
  const results = await Array.fromAsync(
    batch.send({
      requests: prompts.map((prompt) => ({
        type: 'text',
        id: prompt,
        prompt,
        maxOutputTokens,
      })),
      output,
      signal: undefined,
    }),
  );
  return Object.fromEntries(
    results.map((result) => [result.id, outcome(result)]),
  );
}

const exchange = z.object({ response: z.instanceof(ServerResponse) });

/**
 * The channel gives the requests to every server of this process, and other
 * tests run in it at the same time, so only those that name `standIn` count.
 */
async function attach(
  standIn: string,
  clock: AttachableClock,
  signal: AbortSignal,
): Promise<AsyncDisposable> {
  const responses: ServerResponse[] = [];
  const onRequest = (message: unknown) => {
    const { response } = exchange.parse(message);
    if (response.req.headers['stand-in'] === standIn) responses.push(response);
  };
  const isIdle = () => {
    const polls = responses.filter(({ req }) => req.method === 'GET');
    const replies = responses.filter(({ req }) => req.method === 'POST');
    const calls = polls.filter(
      ({ writableEnded, statusCode }) => writableEnded && statusCode === 200,
    );
    return (
      polls.some(({ writableEnded }) => !writableEnded) &&
      replies.filter(({ writableEnded }) => writableEnded).length ===
        calls.length
    );
  };
  const attached = new AsyncDisposableStack();
  subscribe('http.server.request.start', onRequest);
  attached.defer(() => {
    unsubscribe('http.server.request.start', onRequest);
  });
  attached.use(
    await clock.attach({
      idle: async () => {
        if (isIdle()) return false;
        await eventually(() => Promise.resolve(isIdle()), {
          interval: 1,
          signal,
          awaited: () =>
            'the stand-in to reply to each call and ask for the next one',
        });
        return true;
      },
    }),
  );
  return attached;
}

const logLine = z.union([
  z.object({ pid: z.int() }),
  z.object({ prompt: z.string() }),
  z.object({ event: z.string() }),
]);

/**
 * A program named `claude`, first on the PATH of `env`. It talks to its caller
 * as Claude Code with the mod in `plan-mod/` does, and ends with its stdin
 * while `endsWithStdin`. The record of its login says that paid extra usage is
 * off.
 *
 * `body` answers one request: it returns what the mod replies. It reads `ask`,
 * `times` (how often this prompt was asked, this time included) and `asked`
 * (the prompts so far), and it has `answer(output, usage)`, `apiError(kind,
 * status)`, `until(isTrue)`, `logEvent(event)`, `tellFailure(reason)` and
 * `dropPoll()`, which closes the open poll. The mod polls while `isPolling`.
 *
 * `start` runs before anything else. It can set `endsWithStdin`, and
 * `credential`, which is the answer to the question which credential the
 * session spends.
 *
 * The program also ends when its folder is gone, so a caller that fails to end
 * it leaves no process behind.
 */
export async function standInClaude(body: string, start = '') {
  const id = randomUUID();
  const folder = await new TemporaryFiles().directory('stand-in-', {
    files: {
      'package.json': '{"type":"module"}',
      claude: program(id, body, start),
      '.claude.json': '{"oauthAccount":{"hasExtraUsageEnabled":false}}',
    },
  });
  await chmod(join(folder.path, 'claude'), 0o755);
  const log = join(folder.path, 'log.jsonl');

  const parsed = (content: string) =>
    content
      .split('\n')
      .slice(0, -1)
      .map((line) => logLine.parse(JSON.parse(line)));
  const lines = async () => {
    try {
      return parsed(await readFile(log, 'utf8'));
    } catch (error) {
      // Nothing started it yet.
      if (isErrno(error, 'ENOENT')) return [];
      throw error;
    }
  };
  const hasEvent = (
    entries: readonly z.infer<typeof logLine>[],
    event: string,
  ) => entries.some((line) => 'event' in line && line.event === event);
  const pids = async () =>
    (await lines()).flatMap((line) => ('pid' in line ? line.pid : []));
  const prompts = async () =>
    (await lines()).flatMap((line) => ('prompt' in line ? line.prompt : []));
  return {
    env: {
      ...process.env,
      PATH: [folder.path, process.env['PATH']].join(delimiter),
      ANTHROPIC_API_KEY: 'a-key-that-must-not-be-spent',
      ANTHROPIC_AUTH_TOKEN: 'a-token-that-must-not-be-spent',
      ANTHROPIC_BASE_URL: 'http://pool',
      CLAUDE_CONFIG_DIR: folder.path,
      CLAUDE_CODE_USE_BEDROCK: '1',
      CLAUDE_CODE_USE_VERTEX: '1',
      CLAUDE_CODE_USE_FOUNDRY: '1',
    },
    /**
     * Makes each step of `clock` wait until the program has replied to the calls
     * that it took and asks for the next one, as the HTTP server here sees it.
     */
    attachTo: (clock: AttachableClock, signal: AbortSignal) =>
      attach(id, clock, signal),
    /** The process id of each start. */
    pids,
    /** Each prompt, in the order asked. */
    prompts,
    /** Resolves when the program runs. */
    started: (signal: AbortSignal) =>
      eventually(async () => (await pids()).length > 0, {
        interval: 20,
        signal,
        awaited: () => 'the stand-in to start',
      }),
    /** Resolves when `prompt` was asked `times` times. */
    asked: (prompt: string, times: number, signal: AbortSignal) =>
      eventually(
        async () =>
          (await prompts()).filter((each) => each === prompt).length >= times,
        {
          interval: 20,
          signal,
          awaited: async () =>
            `${JSON.stringify(prompt)} to be asked ${times} times; asked: ${JSON.stringify(await prompts())}`,
        },
      ),
    hasLogged: async (event: string) => hasEvent(await lines(), event),
    /** Blocks this whole process until `event` was logged, so nothing here hears of it before. */
    blockUntilLogged: (event: string) => {
      const pause = new Int32Array(new SharedArrayBuffer(4));
      for (let pauses = 0; pauses < 2000; pauses += 1) {
        if (hasEvent(parsed(readFileSync(log, 'utf8')), event)) return;
        Atomics.wait(pause, 0, 0, 5);
      }
      throw new Error(`${event} was not logged`);
    },
    [Symbol.asyncDispose]: () => folder.cleanup(),
  };
}

export function isRunning(pid: number) {
  try {
    return process.kill(pid, 0);
  } catch (error) {
    if (isErrno(error, 'ESRCH')) return false;
    throw error;
  }
}

/** Resolves when no process has one of the ids. */
export const allGone = (pids: readonly number[], signal: AbortSignal) =>
  eventually(() => Promise.resolve(!pids.some(isRunning)), {
    interval: 20,
    signal,
    awaited: () => `the end of process ${pids.filter(isRunning).join(', ')}`,
  });

/**
 * Another process, which runs `act` with the exports of this module at hand.
 * Its disposal kills it when it still runs, and removes its temp folder
 * `temporary`, with what a caller that never disposed its plan left there.
 */
export async function startCaller(env: NodeJS.ProcessEnv, act: string) {
  const temporary = await new TemporaryFiles().directory('caller-');
  const source = `
    import { planOn, send, standInClaude } from ${JSON.stringify(import.meta.url)};
    ${act}`;
  const caller = spawn(
    process.execPath,
    ['--no-warnings', '--input-type=module', '--eval', source],
    {
      env: { ...env, TMPDIR: temporary.path },
      stdio: ['inherit', 'inherit', 'pipe'],
    },
  );
  let written = '';
  caller.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    written += chunk;
  });
  const exited = Promise.withResolvers<number | null>();
  caller.once('exit', exited.resolve);
  const closed = Promise.withResolvers<unknown>();
  caller.once('close', closed.resolve);
  const seen = () => `; it wrote ${JSON.stringify(written)}`;
  return {
    temporary: temporary.path,
    /** Its exit code, null when a signal ended it. */
    exitCode: () =>
      inTime(exited.promise, () => `the end of the caller${seen()}`),
    /** All that it and its host wrote to stderr. */
    stderr: async () => {
      await inTime(
        closed.promise,
        () => `the end of the stderr of the caller${seen()}`,
      );
      return written;
    },
    kill: () => caller.kill('SIGKILL'),
    [Symbol.asyncDispose]: async () => {
      caller.kill('SIGKILL');
      await exited.promise;
      await temporary.cleanup();
    },
  };
}

const program = (
  id: string,
  body: string,
  start: string,
) => `#!/usr/bin/env node
import { appendFileSync, existsSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { text } from 'node:stream/consumers';
import { setTimeout as sleep } from 'node:timers/promises';

const log = (line) => appendFileSync(join(import.meta.dirname, 'log.jsonl'), JSON.stringify(line) + '\\n');
const logEvent = (event) => log({ event });
const toCaller = (method, path, onResponse) =>
  request({ socketPath: process.env.CLAUDE_PLAN_SOCKET, method, path, headers: { 'stand-in': '${id}' } }, async (response) =>
    onResponse({ status: response.statusCode, text: await text(response) }),
  );
const post = (path, value) =>
  new Promise((resolve, reject) => {
    toCaller('POST', path, resolve).on('error', reject).end(JSON.stringify(value));
  });
const tellFailure = (reason) => post('/failed', reason);
let openPoll;
const nextCall = () =>
  new Promise((resolve) => {
    openPoll = toCaller('GET', '/', resolve)
      .on('error', () => resolve({ status: 'dropped' }))
      .end();
  });
const dropPoll = () => openPoll.destroy();
const answer = (output, usage = {}) => ({
  isAnswered: true,
  text: typeof output === 'string' ? output : JSON.stringify(output),
  usage: { input_tokens: 346, output_tokens: 79, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, ...usage },
  model: 'claude-haiku-5-5',
  isSchemaApplied: true,
});
const apiError = (error, status) => ({ isAnswered: false, reason: 'api-error', error, status });
const until = async (isTrue) => {
  while (!isTrue()) await sleep(5);
};
const asked = [];
const reply = async (ask, times) => {
  ${body}
};

let credential = { subtype: 'success', response: { account: { subscriptionType: 'Claude Ultra', apiProvider: 'firstParty' } } };
let isPolling = true;
let endsWithStdin = true;
const start = async () => {
  ${start}
};
log({ pid: process.pid });
setInterval(() => existsSync(import.meta.dirname) || process.exit(), 1000).unref();
const started = start();
createInterface({ input: process.stdin })
  .on('line', async (line) => {
    const { request_id, request } = JSON.parse(line);
    if (request.subtype !== 'initialize') return;
    await started;
    console.log(JSON.stringify({ type: 'keep_alive' }));
    console.log(JSON.stringify({ type: 'control_response', response: { ...credential, request_id } }));
  })
  .on('close', () => endsWithStdin && process.exit());
await started;
while (isPolling) {
  const poll = await nextCall();
  if (poll.status === 204) logEvent('idle poll ended');
  if (poll.status !== 200) continue;
  const { id, ask } = JSON.parse(poll.text);
  log({ prompt: ask.prompt });
  asked.push(ask.prompt);
  const times = asked.filter((prompt) => prompt === ask.prompt).length;
  void reply(ask, times).then((value) => post('/' + id, value));
}
`;
