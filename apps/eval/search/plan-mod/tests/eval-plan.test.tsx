import type { ModelCompleteResult, On } from 'claude-code';
import { expect, mock, test } from 'claude-code/testing';

const answer = (text: string): ModelCompleteResult => ({
  isAnswered: true,
  text,
  usage: {
    input_tokens: 346,
    output_tokens: 79,
    cache_read_input_tokens: 0,
    cache_creation_input_tokens: 0,
  },
  model: 'claude-haiku-5-5',
  isSchemaApplied: true,
});

const call = (id: string) => ({
  id,
  ask: {
    model: 'claude-haiku-5-5',
    prompt: `prompt ${id}`,
    maxTokens: 4096,
    effort: 'low',
    schema: { type: 'object', additionalProperties: false },
  },
});

/**
 * The program that started the session: it gives each poll the next of `polls`,
 * is gone after the last one, and resolves `replies` when `count` have come.
 */
function caller(
  on: On,
  polls: { readonly status: number; readonly text: string }[],
  count: number,
) {
  const received: Record<string, unknown> = {};
  const sockets = new Set<string | undefined>();
  mock.env(on, { CLAUDE_PLAN_SOCKET: '/private/socket' });
  on('session.start', (_, e) => ({ cwd: e.cwd }));
  const replies = new Promise<Record<string, unknown>>((resolve) => {
    on('http.fetch', (_, { url, init }) => {
      if (url === 'http://caller/failed')
        throw new Error('connect ECONNREFUSED');
      sockets.add(init?.socketPath);
      const response = { ok: true, headers: {} };
      if (typeof init?.body === 'string') {
        received[url] = JSON.parse(init.body);
        if (Object.keys(received).length === count) resolve(received);
        return { value: { ...response, status: 204, text: '' } };
      }
      const poll = polls.shift();
      if (poll === undefined) throw new Error('connect ECONNREFUSED');
      return { value: { ...response, ...poll } };
    });
  });
  return { replies, sockets };
}

const start = { cwd: '/', surface: null, isInteractive: false } as const;

test('each request is asked as it was given, with a time limit, and its reply goes back under its id', async ($, on) => {
  const { replies, sockets } = caller(
    on,
    ['a', 'b'].map((id) => ({ status: 200, text: JSON.stringify(call(id)) })),
    2,
  );
  const asked: unknown[] = [];
  const isSecondAsked = new Promise<undefined>((resolve) => {
    on('model.complete', async (_, e) => {
      asked.push(e);
      // The first reply waits for the second request, so both are out at once.
      if (e.prompt === 'prompt b') resolve(undefined);
      await isSecondAsked;
      return { value: answer(e.prompt) };
    });
  });

  await $.session.start(start);

  expect(await replies).toEqual({
    'http://caller/a': answer('prompt a'),
    'http://caller/b': answer('prompt b'),
  });
  expect(asked).toEqual([
    expect.objectContaining({ ...call('a').ask, timeoutMs: 600_000 }),
    expect.objectContaining({ ...call('b').ask, timeoutMs: 600_000 }),
  ]);
  expect([...sockets]).toEqual(['/private/socket']);
});

test('a model call that rejects gives a reply that says why, and an empty poll is followed by the next one', async ($, on) => {
  const { replies } = caller(
    on,
    [
      { status: 204, text: '' },
      { status: 200, text: JSON.stringify(call('a')) },
    ],
    1,
  );

  await $.session.start(start);

  expect(await replies).toEqual({
    'http://caller/a': {
      isAnswered: false,
      reason: 'refused',
      error: expect.stringContaining('model.complete'),
    },
  });
});

test('the first poll does not wait for the start hooks of other plugins', async ($, on) => {
  mock.env(on, { CLAUDE_PLAN_SOCKET: '/private/socket' });
  const isPolled = new Promise<undefined>((resolve) => {
    on('http.fetch', () => {
      resolve(undefined);
      throw new Error('connect ECONNREFUSED');
    });
  });
  on('session.start', async (_, e) => {
    await isPolled;
    return { cwd: e.cwd };
  });

  const session = await $.session.start(start);

  expect(session).toEqual({ cwd: '/' });
});

test('a session that no program started with a socket asks nothing', async ($, on) => {
  let calls = 0;
  mock.env(on, {});
  on('session.start', (_, e) => ({ cwd: e.cwd }));
  on('http.fetch', () => {
    calls += 1;
    throw new Error('no caller');
  });

  await $.session.start(start);

  expect(calls).toBe(0);
});

test('a poll that is refused ends the polls, and the caller hears why', async ($, on) => {
  mock.env(on, { CLAUDE_PLAN_SOCKET: '/private/socket' });
  on('session.start', (_, e) => ({ cwd: e.cwd }));
  let polls = 0;
  const failure = new Promise<unknown>((resolve) => {
    on('http.fetch', (_, { url, init }) => {
      const response = { headers: {}, text: '' };
      if (url === 'http://caller/failed') {
        resolve(init?.body);
        return { value: { ...response, ok: true, status: 204 } };
      }
      polls += 1;
      return { value: { ...response, ok: false, status: 403 } };
    });
  });

  await $.session.start(start);

  expect(await failure).toBe(
    JSON.stringify('Error: http://caller/ answered HTTP 403'),
  );
  expect(polls).toBe(1);
});

test('a reply that the caller does not take is a failure that the caller hears of', async ($, on) => {
  mock.env(on, { CLAUDE_PLAN_SOCKET: '/private/socket' });
  on('session.start', (_, e) => ({ cwd: e.cwd }));
  on('model.complete', () => ({ value: answer('yes') }));
  const failure = new Promise<unknown>((resolve) => {
    on('http.fetch', (_, { url, init }) => {
      const response = { ok: true, headers: {}, text: '', status: 204 };
      if (url === 'http://caller/failed') resolve(init?.body);
      if (url === 'http://caller/')
        return {
          value: { ...response, status: 200, text: JSON.stringify(call('a')) },
        };
      if (url === 'http://caller/a')
        return { value: { ...response, ok: false, status: 403 } };
      return { value: response };
    });
  });

  await $.session.start(start);

  expect(await failure).toBe(
    JSON.stringify('Error: http://caller/a answered HTTP 403'),
  );
});
