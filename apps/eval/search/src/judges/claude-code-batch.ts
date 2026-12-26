import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { ReadableStream } from 'node:stream/web';
import { fileURLToPath } from 'node:url';

import type { BatchApi } from '@zukhruf/batch';
import { FileLock, isErrno } from '@zukhruf/fs';
import { LoadSettingError } from 'ai';
import { z } from 'zod';

import { OwnLogin } from './own-login.ts';

type StartOptions = Parameters<BatchApi['doStartBatch']>[0];
type StartResult = Awaited<ReturnType<BatchApi['doStartBatch']>>;
type Operation = Parameters<BatchApi['doGetBatchStatus']>[0];
type Status = Awaited<ReturnType<BatchApi['doGetBatchStatus']>>;
type Item =
  Awaited<ReturnType<BatchApi['doGetBatchResults']>> extends ReadableStream<
    infer Result
  >
    ? Extract<Result, { readonly type: 'text' }>
    : never;

const CONCURRENCY = 8;
const LOST_HOSTS = 3;

// `/cost` is a command that Claude Code answers itself, so the host asks no
// model but what the mod asks.
const CLAUDE_CODE = [
  'claude',
  '-p',
  '/cost',
  '--model',
  'claude-haiku-5-5',
  '--output-format',
  'json',
  '--plugin-dir',
  fileURLToPath(new URL('../../judge-mod/', import.meta.url)),
] as const;

// The shell records its own process id and then becomes the host, so no host
// runs without a record. Its stdout closes at that moment.
const RECORD_AND_RUN = String.raw`
exec 2>> "$EVAL_JUDGE_JOB/host.log" &&
printf '{"pid":%d,"startedAt":"%s","rows":%d}\n' "$$" "$1" "$2" >> "$EVAL_JUDGE_JOB/hosts.jsonl" &&
shift 2 &&
exec "$@" >&2`;

// Every setting that `$.model.complete` takes. The judgments file records the
// settings of the route, so a request with another one is refused, not sent
// without it.
const judgeRequest = z
  .strictObject({
    prompt: z.tuple([
      z.object({
        role: z.literal('user'),
        content: z.tuple([
          z.object({ type: z.literal('text'), text: z.string() }),
        ]),
      }),
    ]),
    maxOutputTokens: z.int().positive(),
    responseFormat: z.object({
      type: z.literal('json'),
      schema: z.record(z.string(), z.unknown()),
    }),
    toolChoice: z.object({ type: z.literal('auto') }).optional(),
    providerOptions: z.strictObject({
      anthropic: z.strictObject({
        effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']),
      }),
    }),
  })
  .transform(
    ({ prompt, maxOutputTokens, responseFormat, providerOptions }) => ({
      prompt: prompt[0].content[0].text,
      maxTokens: maxOutputTokens,
      effort: providerOptions.anthropic.effort,
      schema: responseFormat.schema,
    }),
  );

const jobRequests = z.array(z.object({ id: z.string() }));

const hostRecords = z.array(
  z.object({
    pid: z.int(),
    startedAt: z.iso.datetime(),
    /** The rows of the job when this host started. */
    rows: z.int(),
  }),
);
type HostRecord = z.infer<typeof hostRecords>[number];

const tokens = z.int().nullish();
const unanswered = z.object({
  isAnswered: z.literal(false),
  reason: z.string(),
  /** The kind of an API error, or why Claude Code refused the request. */
  error: z.string().optional(),
  /** The HTTP status of an API error; null when no response arrived. */
  status: z.int().nullish(),
});
const jobRow = z.discriminatedUnion('isAnswered', [
  z.object({
    isAnswered: z.literal(true),
    text: z.string(),
    isSchemaApplied: z.boolean().optional(),
    usage: z.object({
      input_tokens: z.int(),
      output_tokens: z.int(),
      cache_read_input_tokens: tokens,
      cache_creation_input_tokens: tokens,
    }),
  }),
  unanswered,
]);

/** An error that the mod left in the job folder, in words. */
const recordedError = unanswered.transform(
  ({ reason, error, status }) =>
    `${error ?? reason}${typeof status === 'number' ? ` (HTTP ${status})` : ''}`,
);

/**
 * A batch API whose batches run on this machine: each request is one
 * `$.model.complete` call of the mod in `judge-mod/`, so it spends the usage
 * limits of the plan of this machine's own Claude login, and no API key. No host
 * starts unless the record of that login says that paid extra usage is off.
 *
 * A batch is a folder, and its id is the folder's name: `requests.jsonl`,
 * `job.json`, one file in `rows/` for each reply, `hosts.jsonl`, `host.log`,
 * `host.lock`, and the errors that the mod leaves: `stop.json` and
 * `last-error.json`.
 * One detached Claude Code process, the host, runs the whole batch, so it goes
 * on when the process that started it ends.
 */
export class ClaudeCodeBatch implements BatchApi {
  readonly specificationVersion = 'v4';
  // The part before the dot names the price list.
  readonly provider = 'anthropic.claude-code';
  readonly supportedUrls = {};
  readonly #folder: string;
  readonly #host: readonly [string, ...string[]];
  readonly #login: OwnLogin;

  /**
   * `folder` holds the folders of the batches. `host` is the program that
   * answers the requests of the job that `EVAL_JUDGE_JOB` names, and `env` its
   * environment, less every credential but the login of this machine.
   */
  constructor({
    folder,
    host = CLAUDE_CODE,
    env = process.env,
  }: {
    readonly folder: string;
    readonly host?: readonly [string, ...string[]];
    readonly env?: NodeJS.ProcessEnv;
  }) {
    this.#folder = folder;
    this.#host = host;
    this.#login = new OwnLogin(env);
  }

  async doStartBatch({ requests }: StartOptions): Promise<StartResult> {
    const lines = requests.map((request) => this.#requestLine(request));
    let offset = 0;
    const positions = lines.map((line) => {
      const length = Buffer.byteLength(line);
      const position = [offset, length];
      offset += length;
      return position;
    });
    const claude = await this.#ownLogin();

    const batchId = randomUUID();
    const job = join(this.#folder, batchId);
    await mkdir(join(job, 'rows'), { recursive: true });
    await writeFile(join(job, 'requests.jsonl'), lines.join(''));
    await writeFile(
      join(job, 'job.json'),
      JSON.stringify({ concurrency: CONCURRENCY, lines: positions }),
    );
    await this.#startHost(job, 0, claude);
    return { batchId, status: 'pending', warnings: [] };
  }

  async doGetBatchStatus({ batchId }: Operation): Promise<Status> {
    const job = join(this.#folder, batchId);
    const ids = await this.#ids(job);
    if (ids === undefined)
      return { status: 'failed', error: { message: `${job} is gone` } };
    using lock = FileLock.open(join(job, 'host.lock'));
    const isLocked = lock.tryLock();
    const hosts = hostRecords.parse(await this.#lines(job, 'hosts.jsonl'));
    const last = hosts.at(-1);
    // Read before the rows: a host that ends in between has written its last
    // row by then. Another call that holds the lock is starting a host.
    const isRunning =
      !isLocked || (last !== undefined && (await this.#isRunning(last)));
    const stop = await this.#read(join(job, 'stop.json'), recordedError);
    const items = await this.#items(job, ids);
    const rows = items.filter((item) => item !== undefined);
    const failed = rows.filter(({ status }) => status === 'failed').length;
    const requestCounts = {
      total: ids.length,
      pending: ids.length - rows.length,
      completed: rows.length - failed,
      failed,
    };
    if (requestCounts.pending === 0)
      return { status: 'completed', requestCounts };
    // Only a person can clear this error, so no new host is started.
    if (stop !== undefined)
      return {
        status: 'failed',
        requestCounts,
        error: { message: `the host stopped on ${stop}: ${job}` },
      };
    if (isRunning) return { status: 'pending', requestCounts };
    // A host that started with as many rows as there are now added none.
    const lostHosts = hosts.filter((host) => host.rows === rows.length);
    if (lostHosts.length >= LOST_HOSTS) {
      const lastError = await this.#read(
        join(job, 'last-error.json'),
        recordedError,
      );
      const why =
        lastError === undefined ? '' : `, the last error ${lastError}`;
      return {
        status: 'failed',
        requestCounts,
        error: {
          message: `${LOST_HOSTS} hosts ended with no new row${why}: ${job}`,
        },
      };
    }
    const claude = await this.#ownLogin();
    // The mod asks no request whose row has a file.
    for (const [index, item] of items.entries())
      if (item === undefined)
        await rm(this.#rowPath(job, index), { force: true });
    await this.#startHost(job, rows.length, claude);
    return { status: 'pending', requestCounts };
  }

  async doGetBatchResults({
    batchId,
  }: Operation): Promise<ReadableStream<Item>> {
    const job = join(this.#folder, batchId);
    const ids = await this.#ids(job);
    // `ProviderBatch` counts an id with no item as failed. An error here would
    // keep its reference to this batch, and stop each later judge run.
    if (ids === undefined) return ReadableStream.from([]);
    const items = await this.#items(job, ids);
    return ReadableStream.from(items.filter((item) => item !== undefined));
  }

  /** The item of each request, or undefined when it has no row that parses. */
  async #items(job: string, ids: readonly string[]) {
    return Array.fromAsync(ids.entries(), async ([index, id]) => {
      const row = await this.#read(this.#rowPath(job, index), jobRow);
      return row && this.#item(id, row);
    });
  }

  /** What the mod wrote to a file, or undefined when no whole value is there. */
  async #read<T>(path: string, schema: z.ZodType<T>): Promise<T | undefined> {
    try {
      return schema.parse(JSON.parse(await readFile(path, 'utf8')));
    } catch (error) {
      if (
        isErrno(error, 'ENOENT') ||
        error instanceof SyntaxError ||
        error instanceof z.ZodError
      )
        return undefined;
      throw error;
    }
  }

  #item(id: string, row: z.infer<typeof jobRow>): Item {
    const failed = (message: string): Item => ({
      type: 'text',
      id,
      status: 'failed',
      error: { message },
    });
    if (!row.isAnswered) return failed(row.error ?? row.reason);
    if (row.isSchemaApplied !== true) return failed('schema not applied');
    try {
      JSON.parse(row.text);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      return failed(`not JSON: ${row.text}`);
    }
    const {
      input_tokens: noCache,
      output_tokens: output,
      cache_read_input_tokens,
      cache_creation_input_tokens,
    } = row.usage;
    const cacheRead = cache_read_input_tokens ?? 0;
    const cacheWrite = cache_creation_input_tokens ?? 0;
    return {
      type: 'text',
      id,
      status: 'succeeded',
      result: {
        content: [{ type: 'text', text: row.text }],
        // `$.model.complete` gives no stop reason. A reply that the token cap
        // cut is not whole JSON, so this one stopped by itself.
        finishReason: { unified: 'stop', raw: undefined },
        usage: {
          inputTokens: {
            total: noCache + cacheRead + cacheWrite,
            noCache,
            cacheRead,
            cacheWrite,
          },
          outputTokens: {
            total: output,
            text: undefined,
            reasoning: undefined,
          },
        },
        warnings: [],
      },
    };
  }

  #rowPath(job: string, index: number) {
    return join(job, 'rows', `${index}.json`);
  }

  #requestLine(request: StartOptions['requests'][number]) {
    if (request.type !== 'text')
      throw new TypeError(
        `Request ${request.id} asks for ${request.type}, not text`,
      );
    const options = Object.fromEntries(
      Object.entries<unknown>(request.options).filter(
        ([, value]) => value !== undefined,
      ),
    );
    return `${JSON.stringify({
      id: request.id,
      ask: { model: request.modelId, ...judgeRequest.parse(options) },
    })}\n`;
  }

  /**
   * The id of each request, in the order of the lines, or undefined when the
   * folder of the job is gone.
   */
  async #ids(job: string) {
    try {
      const requests = jobRequests.parse(
        await this.#lines(job, 'requests.jsonl'),
      );
      return requests.map(({ id }) => id);
    } catch (error) {
      if (isErrno(error, 'ENOENT')) return undefined;
      throw error;
    }
  }

  async #lines(job: string, name: string) {
    const content = await readFile(join(job, name), 'utf8');
    // Not readline: it also splits at U+2028, which JSON leaves in a string.
    return content
      .split('\n')
      .slice(0, -1)
      .map((line): unknown => JSON.parse(line));
  }

  async #ownLogin() {
    try {
      return await this.#login.withoutExtraUsage();
    } catch (error) {
      // `ProviderBatch` takes this kind as proof that nothing started. After
      // another one it keeps the start on file, and stops each later judge run.
      throw new LoadSettingError({
        message: Error.isError(error) ? error.message : String(error),
      });
    }
  }

  async #startHost(
    job: string,
    rows: number,
    { args, env }: Awaited<ReturnType<OwnLogin['withoutExtraUsage']>>,
  ) {
    const host = spawn(
      'sh',
      [
        '-c',
        RECORD_AND_RUN,
        'sh',
        new Date().toISOString(),
        String(rows),
        ...this.#host,
        ...args,
      ],
      {
        cwd: this.#folder,
        detached: true,
        stdio: ['ignore', 'pipe', 'ignore'],
        env: {
          ...env,
          // Claude Code would spend this login instead, and no answer of `/cost`
          // says which one it spends.
          CLAUDE_CODE_OAUTH_TOKEN: undefined,
          EVAL_JUDGE_JOB: job,
        },
      },
    );
    host.unref();
    await Promise.all([once(host, 'spawn'), text(host.stdout)]);
  }

  async #isRunning({ pid, startedAt }: HostRecord) {
    const ps = spawn('ps', ['-o', 'lstart=', '-p', String(pid)], {
      stdio: ['ignore', 'pipe', 'inherit'],
      env: { ...process.env, LC_ALL: 'C' },
    });
    const [started] = await Promise.all([text(ps.stdout), once(ps, 'close')]);
    // `ps` exits with 1 when no process has the id.
    if (ps.exitCode === 1) return false;
    if (ps.exitCode !== 0)
      throw new Error(`ps failed to read the process ${pid}`);
    // The system gives the id of a process that ended to a new one, so the time
    // of the start decides. `ps` rounds it, and a clock correction moves it.
    return Math.abs(Date.parse(started) - Date.parse(startedAt)) < 60_000;
  }
}
