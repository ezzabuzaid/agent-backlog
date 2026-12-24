import type {
  ModelCompleteRequest,
  ModelCompleteResult,
  Register,
} from 'claude-code';

import type { Fault, Job, JobRequest, Row } from '../types/index.d.ts';

// The waits between 20 tries of one request add up to 2 hours, so the three
// hosts that a job may lose outlast the 5 hours of a plan's limit. A time-out
// costs 10 minutes more for each try.
const TRIES = { outage: 20, timeOut: 3 };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const isJob = (value: unknown): value is Job =>
  isRecord(value) &&
  typeof value['concurrency'] === 'number' &&
  Array.isArray(value['lines']) &&
  value['lines'].every(
    (line) =>
      Array.isArray(line) && line.length === 2 && line.every(Number.isInteger),
  );

const isJobRequest = (value: unknown): value is JobRequest =>
  isRecord(value) &&
  typeof value['id'] === 'string' &&
  isRecord(value['ask']) &&
  typeof value['ask']['model'] === 'string' &&
  typeof value['ask']['prompt'] === 'string';

function parsed<T>(text: string, is: (value: unknown) => value is T): T {
  const value: unknown = JSON.parse(text);
  if (is(value)) return value;
  throw new TypeError(`The job holds another shape: ${text.slice(0, 200)}`);
}

/**
 * What a reply with no answer leads to: a failed row, because the fault is in
 * the request or its reply; another try, because the fault can clear; or the
 * stop of the job, for every kind that has no case here.
 */
function consequence(reply: Fault): 'row' | 'stop' | keyof typeof TRIES {
  const kind = reply.reason === 'api-error' ? reply.error : reply.reason;
  switch (kind) {
    case 'invalid_request':
    case 'model_not_found':
    case 'max_output_tokens':
    case 'empty-reply':
      return 'row';
    case 'rate_limit':
    case 'overloaded':
    case 'server_error':
      return 'outage';
    case 'aborted':
      return 'timeOut';
    case 'unknown':
      // With no status, no response arrived: a dropped connection.
      return reply.reason === 'api-error' && reply.status === null
        ? 'outage'
        : 'stop';
    default:
      return 'stop';
  }
}

export const register: Register = (on) => {
  on('session.start', async ($, e, next) => {
    const session = await next(e);
    const folder = await $.env.get('EVAL_JUDGE_JOB');
    if (folder === undefined) return session;

    const { concurrency, lines } = parsed(
      await $.fs.read(`${folder}/job.json`),
      isJob,
    );
    const rows = await $.fs.list(`${folder}/rows`);
    const answered = new Set(rows.map(({ name }) => name));
    const queue = [...lines.entries()]
      .filter(([index]) => !answered.has(`${index}.json`))
      .values();

    // A file counts as soon as its name exists, so it gets the name whole.
    const save = async (index: number, name: string, value: Row) => {
      const part = `${folder}/rows/${index}.part`;
      await $.fs.write(part, JSON.stringify(value));
      await $.fs.rename(part, `${folder}/${name}`);
    };

    let isStopped = false;
    let givenUpInARow = 0;

    const ask = async (
      index: number,
      request: ModelCompleteRequest,
    ): Promise<Row | undefined> => {
      const triesLeft = { ...TRIES };
      for (let wait = 15; !isStopped; wait = Math.min(wait * 2, 480)) {
        let reply: ModelCompleteResult;
        try {
          reply = await $.model.complete({ ...request, timeoutMs: 600_000 });
        } catch (error) {
          return { isAnswered: false, reason: 'refused', error: String(error) };
        }
        if (reply.isAnswered) return reply;
        const step = consequence(reply);
        if (step === 'row') return reply;
        if (step === 'stop') {
          isStopped = true;
          await save(index, 'stop.json', reply);
          return undefined;
        }
        triesLeft[step] -= 1;
        if (triesLeft[step] === 0) {
          givenUpInARow += 1;
          if (givenUpInARow >= concurrency) isStopped = true;
          await save(index, 'last-error.json', reply);
          return undefined;
        }
        // Not $.clock.sleep: its time counts against the 10 seconds that a hook
        // has for itself, and the time of every other $ call does not.
        await $.process.run(['sleep', String(wait)], { timeoutMs: 600_000 });
      }
      return undefined;
    };

    const work = async () => {
      for (const [index, [offset, length]] of queue) {
        if (isStopped) return;
        const line = await $.fs.read(`${folder}/requests.jsonl`, {
          offset,
          length,
        });
        const row = await ask(index, parsed(line, isJobRequest).ask);
        // No row: the next host asks the request again.
        if (row === undefined) continue;
        if (row.isAnswered) givenUpInARow = 0;
        await save(index, `rows/${index}.json`, row);
      }
    };
    // Awaited here: a headless session waits only 30 seconds for the work of
    // $.session.waitUntil when it exits.
    await Promise.all(Array.from({ length: concurrency }, work));
    return session;
  });
};
