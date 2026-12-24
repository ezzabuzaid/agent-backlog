import type { ModelApiError, ModelCompleteResult, On } from 'claude-code';
import { expect, mock, test } from 'claude-code/testing';

const usage = {
  input_tokens: 346,
  output_tokens: 79,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
};

/** The reply of a model that answered. */
const answer = (text: string): ModelCompleteResult => ({
  isAnswered: true,
  text,
  usage,
  model: 'claude-haiku-5-5',
  isSchemaApplied: true,
});

const apiError = (
  status: number | null,
  error: ModelApiError,
): ModelCompleteResult => ({
  isAnswered: false,
  reason: 'api-error',
  status,
  error,
  usage,
});

const timeOut: ModelCompleteResult = {
  isAnswered: false,
  reason: 'aborted',
  usage,
};

const ask = (prompt: string) => ({
  model: 'claude-haiku-5-5',
  prompt,
  maxTokens: 4096,
  effort: 'low',
  schema: { type: 'object', additionalProperties: false },
});

/** The files of a job folder whose requests have these prompts, by path. */
function job(prompts: readonly string[]) {
  let offset = 0;
  const lines = prompts.map((prompt, index) => {
    const text = `${JSON.stringify({ id: `id-${index}`, ask: ask(prompt) })}\n`;
    const line = { text, at: [offset, text.length] };
    offset += text.length;
    return line;
  });
  return new Map([
    ['/job/requests.jsonl', lines.map(({ text }) => text).join('')],
    [
      '/job/job.json',
      JSON.stringify({ concurrency: 2, lines: lines.map(({ at }) => at) }),
    ],
  ]);
}

/** Answers the mod's calls on a session, a disk and the `sleep` program. */
function machine(on: On, files: Map<string, string>) {
  const rows = () =>
    [...files.keys()].filter((path) => path.startsWith('/job/rows/'));
  mock.env(on, { EVAL_JUDGE_JOB: '/job' });
  on('session.start', (_, e) => ({ cwd: e.cwd }));
  on('fs.list', () => ({
    value: rows().map((path) => ({
      name: path.slice('/job/rows/'.length),
      kind: 'file' as const,
      size: 8,
      mtimeMs: 0,
      isLink: false,
    })),
  }));
  on('fs.read', (_, e) => {
    const from = e.offset ?? 0;
    const text = files.get(e.path) ?? '';
    return { value: text.slice(from, from + (e.length ?? text.length)) };
  });
  on('fs.write', (_, e) => {
    files.set(e.path, e.text);
    return { value: undefined };
  });
  on('fs.rename', (_, e) => {
    files.set(e.to, files.get(e.from) ?? '');
    files.delete(e.from);
    return { value: undefined };
  });
  const waits: (readonly string[])[] = [];
  on('process.run', (_, e) => {
    waits.push(e.argv);
    return {
      value: {
        exitCode: 0,
        stdout: '',
        stderr: '',
        isStdoutTruncated: false,
        isStderrTruncated: false,
      },
    };
  });
  return { rows, waits };
}

const start = { cwd: '/', surface: null, isInteractive: false } as const;

test('each request without a row is asked once with its own settings and a time limit, and its reply becomes its row', async ($, on) => {
  const files = job(['done', 'one', 'two']);
  files.set('/job/rows/0.json', 'finished');
  machine(on, files);
  const asked: unknown[] = [];
  on('model.complete', (_, e) => {
    asked.push(e);
    return { value: answer(`"${e.prompt}"`) };
  });

  await $.session.start(start);

  expect(asked).toEqual([
    expect.objectContaining({ ...ask('one'), timeoutMs: 600_000 }),
    expect.objectContaining({ ...ask('two'), timeoutMs: 600_000 }),
  ]);
  expect(files.get('/job/rows/0.json')).toBe('finished');
  expect(JSON.parse(files.get('/job/rows/1.json') ?? '')).toEqual(
    answer('"one"'),
  );
  expect(JSON.parse(files.get('/job/rows/2.json') ?? '')).toEqual(
    answer('"two"'),
  );
});

test('an error that can pass is waited out longer each time and asked again; a refused request is its row', async ($, on) => {
  const files = job(['limited', 'refused']);
  const { waits } = machine(on, files);
  const outage = [
    apiError(429, 'rate_limit'),
    apiError(529, 'overloaded'),
    apiError(500, 'server_error'),
    apiError(null, 'unknown'),
    timeOut,
  ];
  const refused = apiError(400, 'invalid_request');
  on('model.complete', (_, e) => ({
    value:
      e.prompt === 'refused' ? refused : (outage.shift() ?? answer('"yes"')),
  }));

  await $.session.start(start);

  expect(waits).toEqual([
    ['sleep', '15'],
    ['sleep', '30'],
    ['sleep', '60'],
    ['sleep', '120'],
    ['sleep', '240'],
  ]);
  expect(JSON.parse(files.get('/job/rows/0.json') ?? '')).toEqual(
    answer('"yes"'),
  );
  expect(JSON.parse(files.get('/job/rows/1.json') ?? '')).toEqual(refused);
});

test('requests that always time out are given up after 3 tries each, and their worker answers the rest of the queue', async ($, on) => {
  const files = job(['silent 1', 'slow', 'fine', 'silent 2', 'last']);
  const { rows } = machine(on, files);
  let askedLast = () => {};
  const lastIsAsked = new Promise<void>((resolve) => {
    askedLast = resolve;
  });
  const silent: string[] = [];
  on('model.complete', async (_, e) => {
    if (e.prompt.startsWith('silent')) {
      silent.push(e.prompt);
      return { value: timeOut };
    }
    // Keeps the other worker busy, so one worker meets both silent requests.
    if (e.prompt === 'slow') await lastIsAsked;
    if (e.prompt === 'last') askedLast();
    return { value: answer('"yes"') };
  });

  await $.session.start(start);

  expect(silent).toEqual([
    'silent 1',
    'silent 1',
    'silent 1',
    'silent 2',
    'silent 2',
    'silent 2',
  ]);
  expect(rows().toSorted()).toEqual([
    '/job/rows/1.json',
    '/job/rows/2.json',
    '/job/rows/4.json',
  ]);
  expect(JSON.parse(files.get('/job/last-error.json') ?? '')).toEqual(timeOut);
});

test('in an outage the host ends when a request of each worker ran out of its 20 tries, and leaves the error', async ($, on) => {
  const files = job(['1', '2', '3', '4', '5', '6']);
  const { rows } = machine(on, files);
  const limited = apiError(429, 'rate_limit');
  const asked: string[] = [];
  on('model.complete', (_, e) => {
    asked.push(e.prompt);
    return { value: limited };
  });

  await $.session.start(start);

  expect(asked.filter((prompt) => prompt === '1').length).toBe(20);
  expect(asked.filter((prompt) => prompt === '2').length).toBe(20);
  expect(asked).not.toContain('4');
  expect(rows()).toEqual([]);
  expect(JSON.parse(files.get('/job/last-error.json') ?? '')).toEqual(limited);
  // The next host may find the outage over.
  expect(files.has('/job/stop.json')).toBe(false);
});

test('an error that a person must clear stops the job at once and is left in its folder', async ($, on) => {
  const files = job(['1', '2', '3', '4']);
  const { rows, waits } = machine(on, files);
  const signedOut = apiError(401, 'authentication_failed');
  const asked: string[] = [];
  on('model.complete', (_, e) => {
    asked.push(e.prompt);
    return { value: signedOut };
  });

  await $.session.start(start);

  expect(asked).toEqual(['1', '2']);
  expect(waits).toEqual([]);
  expect(rows()).toEqual([]);
  expect(JSON.parse(files.get('/job/stop.json') ?? '')).toEqual(signedOut);
});

test('an error of a kind that the mod does not know stops the job', async ($, on) => {
  const files = job(['1', '2', '3', '4']);
  machine(on, files);
  // A kind that a later Claude Code adds is in no type of this one.
  const later = Object.assign(apiError(403, 'unknown'), {
    error: 'plan_paused',
  });
  const asked: string[] = [];
  on('model.complete', (_, e) => {
    asked.push(e.prompt);
    return { value: later };
  });

  await $.session.start(start);

  expect(asked).toEqual(['1', '2']);
  expect(JSON.parse(files.get('/job/stop.json') ?? '')).toEqual(later);
});

test('a session without a job asks no model', async ($, on) => {
  mock.env(on, {});
  on('session.start', (_, e) => ({ cwd: e.cwd }));
  let calls = 0;
  on('model.complete', () => {
    calls += 1;
    return { value: answer('""') };
  });

  await $.session.start(start);

  expect(calls).toBe(0);
});
