import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import { readFileSync } from 'node:fs';
import { chmod, readFile } from 'node:fs/promises';
import { ServerResponse } from 'node:http';
import { delimiter, join } from 'node:path';
import { text } from 'node:stream/consumers';

import { type AttachableClock, type WallClock, poll } from '@zukhruf/async';
import { type BatchResult, LocalBatch } from '@zukhruf/batch';
import { TemporaryFiles, isErrno } from '@zukhruf/fs';
import { Output } from 'ai';
import { z } from 'zod';

import { ClaudePlan } from '../judges/claude-plan.ts';

/** The settings of a judge's request. */
export const settings = {
  maxOutputTokens: 4096,
  providerOptions: { anthropic: { effort: 'low' } },
  output: Output.object({
    schema: z.object({ rationale: z.string(), score: z.int() }),
  }),
};

export const planOn = (env: NodeJS.ProcessEnv, clock: WallClock = globalThis) =>
  new ClaudePlan({ env, clock });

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
        await poll(async () => isIdle() || undefined, {
          interval: 1,
          clock: globalThis,
          signal,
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
 * as Claude Code with the mod in `plan-mod/` does, and ends with its stdin.
 *
 * `body` answers one request: it returns what the mod replies. It reads `ask`,
 * `times` (how often this prompt was asked, this time included) and `asked`
 * (the prompts so far), and it has `answer(output, usage)`, `apiError(kind,
 * status)`, `until(isTrue)`, `logEvent(event)`, `tellFailure(reason)` and
 * `dropPoll()`, which closes the open poll. The mod polls while `isPolling`.
 *
 * `start` runs before anything else. It can set `account`, which is what the
 * session says of its credential.
 */
export async function standInClaude(body: string, start = '') {
  const id = randomUUID();
  const folder = await new TemporaryFiles().directory('stand-in-', {
    files: {
      'package.json': '{"type":"module"}',
      claude: program(id, body, start),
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
  const until = (isTrue: () => Promise<boolean>, signal: AbortSignal) =>
    poll(async () => (await isTrue()) || undefined, {
      interval: 20,
      clock: globalThis,
      signal,
    });
  return {
    env: {
      ...process.env,
      PATH: [folder.path, process.env['PATH']].join(delimiter),
      ANTHROPIC_API_KEY: 'a-key-that-must-not-be-spent',
      ANTHROPIC_AUTH_TOKEN: 'a-token-that-must-not-be-spent',
      ANTHROPIC_BASE_URL: 'http://pool',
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
      until(async () => (await pids()).length > 0, signal),
    /** Resolves when `prompt` was asked `times` times. */
    asked: (prompt: string, times: number, signal: AbortSignal) =>
      until(
        async () =>
          (await prompts()).filter((each) => each === prompt).length >= times,
        signal,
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
  poll(async () => !pids.some(isRunning) || undefined, {
    interval: 20,
    clock: globalThis,
    signal,
  });

/**
 * Another process, which runs `act` with the exports of this module at hand.
 * `exitCode` is null when a signal ended it. `stderr` is all that it and its
 * host wrote there.
 */
export function startCaller(env: NodeJS.ProcessEnv, act: string) {
  const source = `
    import { planOn, send, standInClaude } from ${JSON.stringify(import.meta.url)};
    ${act}`;
  const caller = spawn(
    process.execPath,
    ['--no-warnings', '--input-type=module', '--eval', source],
    { env, stdio: ['inherit', 'inherit', 'pipe'] },
  );
  const { promise: exitCode, resolve } = Promise.withResolvers<number | null>();
  caller.once('exit', (code) => {
    resolve(code);
  });
  return {
    exitCode,
    stderr: text(caller.stderr),
    kill: () => caller.kill('SIGKILL'),
  };
}

const program = (
  id: string,
  body: string,
  start: string,
) => `#!/usr/bin/env node
import { appendFileSync } from 'node:fs';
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

let account = { subscriptionType: 'Claude Ultra', apiProvider: 'firstParty' };
let isPolling = true;
const start = async () => {
  ${start}
};
log({ pid: process.pid });
const started = start();
createInterface({ input: process.stdin })
  .on('line', async (line) => {
    const { request_id, request } = JSON.parse(line);
    if (request.subtype !== 'initialize') return;
    await started;
    console.log(JSON.stringify({ type: 'keep_alive' }));
    console.log(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id, response: { account } } }));
  })
  .on('close', () => process.exit());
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
