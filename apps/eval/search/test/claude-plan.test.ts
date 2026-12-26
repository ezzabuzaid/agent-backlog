import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { TemporaryFiles } from '@zukhruf/fs';
import { Command } from '@zukhruf/process';
import { TestClock } from '@zukhruf/testing/clock';
import { Output, generateText } from 'ai';
import { z } from 'zod';

import {
  allGone,
  isRunning,
  planOn,
  send,
  settings,
  standInClaude,
  startCaller,
} from '../src/testing/stand-in-claude.ts';

const yes = `answer({ rationale: 'same work', score: 1 })`;
const sameWork = { rationale: 'same work', score: 1 };
/** The start of a host that only a SIGKILL ends. */
const stubborn = `endsWithStdin = false;
  process.on('SIGTERM', () => logEvent('SIGTERM'));`;
const MINUTE = 60_000;
// The session window of the plan, and a quarter of an hour.
const LONGEST_WAIT = 315 * MINUTE;

/** A configuration folder of Claude Code, whose record of the login is `record`. */
const signedIn = (record: string) =>
  new TemporaryFiles().directory('login-', {
    files: { '.claude.json': record },
  });
const EXTRA_USAGE_OFF = '{"oauthAccount":{"hasExtraUsageEnabled":false}}';

test('a request is asked with its own settings and no credential but the plan login, and gives its reply with its usage', async () => {
  await using claude = await standInClaude(
    `const spent = Object.keys(process.env).filter((name) => /^(ANTHROPIC|CLAUDE_CODE_USE)_/.test(name));
    return answer(
      { rationale: [ask.model, ask.effort, ask.maxTokens, ask.prompt, ...spent].join(' '), score: 1 },
      { cache_read_input_tokens: 4, cache_creation_input_tokens: 50 },
    );`,
  );
  await using plan = planOn(claude.env);

  const reply = await generateText({
    ...settings,
    providerOptions: { anthropic: { effort: 'high' } },
    model: plan.languageModel('claude-haiku-5-5'),
    prompt: 'größer?\u2028',
  });

  assert.deepEqual(reply.output, {
    rationale: 'claude-haiku-5-5 high 4096 größer?\u2028 ANTHROPIC_BASE_URL',
    score: 1,
  });
  assert.deepEqual(
    [reply.usage.inputTokens, reply.usage.outputTokens],
    [400, 79],
  );
});

test('a schema is sent without the keywords that the API refuses', async () => {
  await using claude = await standInClaude(
    `const { value } = ask.schema.properties;
    return answer({ sent: JSON.stringify(value), value: { integer: 1, string: 'same' }[value.type] });`,
  );
  await using plan = planOn(claude.env);
  /** What the host is asked for in place of `value`. */
  const sent = async (value: z.ZodType) => {
    const { output } = await generateText({
      ...settings,
      output: Output.object({ schema: z.object({ sent: z.string(), value }) }),
      model: plan.languageModel('claude-haiku-5-5'),
      prompt: 'a',
    });
    return z.unknown().parse(JSON.parse(output.sent));
  };

  assert.deepEqual(
    [await sent(z.int()), await sent(z.string().min(2))],
    [
      {
        type: 'integer',
        description: 'minimum: -9007199254740991; maximum: 9007199254740991.',
      },
      { type: 'string', description: 'min length: 2.' },
    ],
  );
});

test('a session that spends another credential than the plan login is ended before it is asked', async (t) => {
  /** Why the send stopped, and whether the host was asked and still runs. */
  const stops = async (credential: unknown) => {
    await using claude = await standInClaude(
      `return ${yes};`,
      `credential = ${JSON.stringify(credential)};`,
    );
    await using plan = planOn(claude.env);
    const [end] = await Promise.allSettled([send(plan, ['a'])]);
    const pids = await claude.pids();
    if (end.status === 'rejected') await allGone(pids, t.signal);
    return {
      reason: end.status === 'rejected' ? String(end.reason) : end.status,
      hosts: pids.length,
      asked: await claude.prompts(),
    };
  };
  const spends = (account: Readonly<Record<string, string>>) =>
    stops({
      subtype: 'success',
      response: { account: { ...account, email: 'person@example.com' } },
    });
  const stopped = (reason: string) => ({ reason, hosts: 1, asked: [] });
  const refused = (account: string) =>
    stopped(
      `Error: Claude Code does not spend a Claude plan login: ${account}`,
    );

  assert.deepEqual(
    {
      key: await spends({ apiKeySource: 'ANTHROPIC_API_KEY' }),
      keyBesideThePlan: await spends({
        subscriptionType: 'max',
        apiKeySource: 'apiKeyHelper',
        apiProvider: 'firstParty',
      }),
      token: await spends({
        subscriptionType: 'max',
        tokenSource: 'ANTHROPIC_AUTH_TOKEN',
        apiProvider: 'firstParty',
      }),
      cloud: await spends({ subscriptionType: 'max', apiProvider: 'bedrock' }),
      noPlan: await spends({ apiProvider: 'firstParty' }),
      nothing: await spends({}),
      noAnswer: await stops({ subtype: 'error', error: 'not signed in' }),
    },
    {
      key: refused('{"apiKeySource":"ANTHROPIC_API_KEY"}'),
      keyBesideThePlan: refused(
        '{"subscriptionType":"max","apiKeySource":"apiKeyHelper","apiProvider":"firstParty"}',
      ),
      token: refused(
        '{"subscriptionType":"max","tokenSource":"ANTHROPIC_AUTH_TOKEN","apiProvider":"firstParty"}',
      ),
      cloud: refused('{"subscriptionType":"max","apiProvider":"bedrock"}'),
      noPlan: refused('{"apiProvider":"firstParty"}'),
      nothing: refused('{}'),
      noAnswer: stopped(
        'Error: Claude Code cannot say which credential it spends: not signed in',
      ),
    },
  );
});

test('a session is told to talk to Anthropic itself, whatever address its caller names', async () => {
  await using login = await signedIn(EXTRA_USAGE_OFF);
  await using claude = await standInClaude(
    `const flag = JSON.parse(process.argv[process.argv.indexOf('--settings') + 1]);
    return answer({ rationale: flag.env.ANTHROPIC_BASE_URL, score: 1 });`,
  );
  await using plan = planOn({
    ...claude.env,
    ANTHROPIC_BASE_URL: 'http://pool',
    CLAUDE_CONFIG_DIR: login.path,
  });

  // Claude Code takes this flag before the user's settings and the environment.
  assert.deepEqual(await send(plan, ['a']), {
    a: { rationale: 'https://api.anthropic.com', score: 1 },
  });
});

test('no session starts unless the record of the login says that paid extra usage is off', async () => {
  /** What a send gives, and how many sessions started. */
  const sends = async (login: { readonly path: string }) => {
    await using claude = await standInClaude(`return ${yes};`);
    await using plan = planOn({ ...claude.env, CLAUDE_CONFIG_DIR: login.path });
    const [end] = await Promise.allSettled([send(plan, ['a'])]);
    return [
      end.status === 'rejected' ? String(end.reason) : end.value,
      (await claude.pids()).length,
    ];
  };
  await using off = await signedIn(EXTRA_USAGE_OFF);
  await using on = await signedIn(
    '{"oauthAccount":{"hasExtraUsageEnabled":true}}',
  );
  await using signedOut = await signedIn('{}');
  await using broken = await signedIn('person@example.com');
  await using missing = await new TemporaryFiles().directory('login-');
  const unknown = (login: { readonly path: string }, why: string) =>
    `Error: Cannot tell whether the Claude login of this machine has paid extra usage on: ${join(login.path, '.claude.json')} ${why}. Sign in with "claude auth login".`;

  assert.deepEqual(
    {
      off: await sends(off),
      on: await sends(on),
      signedOut: await sends(signedOut),
      broken: await sends(broken),
      missing: await sends(missing),
    },
    {
      off: [{ a: sameWork }, 1],
      on: [
        `Error: The Claude login of this machine has paid extra usage on (${join(on.path, '.claude.json')}): a run past the plan limit would be billed. Switch it off at https://claude.ai/settings/usage, then sign in again with "claude auth login".`,
        0,
      ],
      signedOut: [unknown(signedOut, 'does not say'), 0],
      broken: [unknown(broken, 'is not JSON'), 0],
      missing: [unknown(missing, 'is missing'), 0],
    },
  );
});

test('requests that are out at once get their own replies from one host', async () => {
  await using claude = await standInClaude(
    `if (ask.prompt === '0') await until(() => asked.includes('7'));
    return answer({ rationale: ask.prompt, score: 1 });`,
  );
  await using plan = planOn(claude.env);
  const prompts = Array.from({ length: 20 }, (_, index) => String(index));

  const results = await send(plan, prompts);

  assert.deepEqual(
    results,
    Object.fromEntries(
      prompts.map((prompt) => [prompt, { rationale: prompt, score: 1 }]),
    ),
  );
  assert.equal((await claude.pids()).length, 1);
});

test('a fault of one request fails that request alone, and it is asked once', async () => {
  await using claude = await standInClaude(
    `switch (ask.prompt) {
      case 'bad': return apiError('invalid_request', 400);
      case 'refused': return { isAnswered: false, reason: 'refused', error: 'the model is blocked' };
      default: return ${yes};
    }`,
  );
  await using plan = planOn(claude.env);
  const prompts = ['good', 'bad', 'refused', 'also good'];

  const { bad, refused, ...answered } = await send(plan, prompts);

  assert.deepEqual(answered, { good: sameWork, 'also good': sameWork });
  // LocalBatch puts words of its own before those of the provider.
  const failure = z.looseObject({ message: z.string() });
  const type = 'AI_APICallError';
  const { message: badMessage, ...badError } = failure.parse(bad);
  assert.deepEqual(badError, { type, statusCode: 400 });
  assert.match(badMessage, /Claude Code: invalid_request \(HTTP 400\)$/);
  const { message: refusedMessage, ...refusedError } = failure.parse(refused);
  assert.deepEqual(refusedError, { type });
  assert.match(refusedMessage, /Claude Code: the model is blocked$/);
  assert.deepEqual((await claude.prompts()).toSorted(), prompts.toSorted());
});

test('a paid reply that is unfit fails its request alone and keeps its usage, and it is asked once', async () => {
  await using claude = await standInClaude(
    `const used = { output_tokens: 4096 };
    switch (ask.prompt) {
      case 'no schema': return { ...${yes}, isSchemaApplied: false };
      case 'empty': return { isAnswered: false, reason: 'empty-reply', usage: ${yes}.usage };
      case 'cut to nothing': return { isAnswered: false, reason: 'empty-reply', usage: answer('', used).usage };
      case 'at the cap': return answer({ rationale: 'same work', score: 1 }, used);
      case 'under the cap': return answer({ rationale: 'same work', score: 1 }, { output_tokens: 4095 });
      case 'prose': return answer('Sure: {"rationale":"","score":1}');
    }`,
  );
  await using plan = planOn(claude.env);
  const prompts = [
    'no schema',
    'empty',
    'cut to nothing',
    'at the cap',
    'under the cap',
    'prose',
  ];

  const results = await send(plan, prompts);

  const type = 'AI_NoObjectGeneratedError';
  const cut = {
    type,
    message: 'Claude Code: the reply has 4096 tokens and the cap is 4096',
    finishReason: 'length',
    tokens: [346, 4096],
  };
  const stopped = { type, finishReason: 'stop', tokens: [346, 79] };
  assert.deepEqual(results, {
    'no schema': {
      ...stopped,
      message: 'Claude Code: the schema was not applied',
    },
    empty: { ...stopped, message: 'Claude Code: the reply has no text' },
    'cut to nothing': cut,
    'at the cap': cut,
    'under the cap': sameWork,
    prose: {
      ...stopped,
      message: 'No object generated: could not parse the response.',
    },
  });
  assert.deepEqual((await claude.prompts()).toSorted(), prompts.toSorted());
});

test('a short failure is asked again and then answered', async () => {
  await using claude = await standInClaude(
    `if (times > 1) return ${yes};
    return {
      overloaded: apiError('overloaded', 529),
      broken: apiError('server_error', 500),
      dropped: apiError('unknown', null),
      silent: { isAnswered: false, reason: 'aborted' },
    }[ask.prompt];`,
  );
  await using plan = planOn(claude.env);
  const prompts = ['overloaded', 'broken', 'dropped', 'silent'];

  const results = await send(plan, prompts);

  assert.deepEqual(
    results,
    Object.fromEntries(prompts.map((prompt) => [prompt, sameWork])),
  );
  assert.deepEqual(
    (await claude.prompts()).toSorted(),
    [...prompts, ...prompts].toSorted(),
  );
});

test('a rate limit is waited out without a try of the AI SDK, and then answered', async () => {
  await using claude = await standInClaude(
    `return times < 3 ? apiError('rate_limit', 429) : ${yes};`,
  );
  await using plan = planOn(claude.env);

  const reply = await generateText({
    ...settings,
    model: plan.languageModel('claude-haiku-5-5'),
    maxRetries: 0,
    prompt: 'a',
  });

  assert.deepEqual(reply.output, sameWork);
  assert.deepEqual(await claude.prompts(), ['a', 'a', 'a']);
});

test('a wait of minutes for the plan limit is said once for all requests, with its end, and again for a later send', async () => {
  const body = `
    const refusals = { 'for seconds': 3, 'for ever': Infinity }[ask.prompt] ?? 8;
    return times > refusals ? ${yes} : apiError('rate_limit', 429);`;

  await using caller = await startCaller(
    { ...process.env, TZ: 'UTC' },
    `import { TestClock } from ${JSON.stringify(import.meta.resolve('@zukhruf/testing/clock'))};
    const signal = AbortSignal.timeout(60_000);
    await using clock = new TestClock({ signal, diagnostic: console.error }, 0);
    await using claude = await standInClaude(${JSON.stringify(body)});
    await using plan = planOn(claude.env, clock);
    await using work = await claude.attachTo(clock, signal);
    for (const prompts of [['for seconds'], [...'abcdefgh'], ['for ever'], ['i']]) {
      process.stderr.write(prompts.join(' ') + '\\n');
      const sent = Promise.allSettled([send(plan, prompts)]);
      await Promise.all(prompts.map((prompt) => claude.asked(prompt, 1, signal)));
      await clock.setSystemTime(Date.UTC(2026, 0, 1));
      await clock.until(sent);
    }`,
  );

  const starts =
    'Claude plan: the limit is reached. Requests wait for it until 1 Jan 2026, 05:15:00 UTC, then the send stops.';
  const ends = 'Claude plan: the wait for the limit is over.';
  assert.deepEqual((await caller.stderr()).split('\n'), [
    'for seconds',
    'a b c d e f g h',
    starts,
    ends,
    'for ever',
    starts,
    'i',
    starts,
    ends,
    '',
  ]);
  assert.equal(await caller.exitCode(), 0);
});

test('the waits for a plan limit grow, and a limit longer than the session window stops the send, whatever the plan answers to others', async (t) => {
  await using clock = new TestClock(t, 0);
  await using claude = await standInClaude(
    `return ask.prompt === 'a' ? apiError('rate_limit', 429) : ${yes};`,
  );
  await using plan = planOn(claude.env, clock);
  await using _work = await claude.attachTo(clock, t.signal);
  const timesAsked = async () =>
    (await claude.prompts()).filter((prompt) => prompt === 'a').length;
  /** How often the request is asked again until the clock is at `end`. */
  const retriesUntil = async (end: number) => {
    const before = await timesAsked();
    await clock.tick(end - clock.performance.now());
    return (await timesAsked()) - before;
  };
  const rejected = assert.rejects(send(plan, ['a']), {
    message:
      'The Claude plan refused a request for 5 hours and 15 minutes. A limit longer than its 5-hour window is a weekly limit, or a refusal of this route.',
  });
  await claude.asked('a', 1, t.signal);

  const early = await retriesUntil(40_000);
  const later = await retriesUntil(5 * MINUTE);
  const others = await send(plan, ['b']);
  await retriesUntil(LONGEST_WAIT - 1);
  const last = await retriesUntil(LONGEST_WAIT);

  // 1 + 2 + 4 + 8 + 16 seconds pass before the fifth.
  assert.ok(early >= 1, `${early} in the first 40 seconds`);
  assert.ok(early <= 5, `${early} in the first 40 seconds`);
  // A wait as long as the longest one of the first 40 seconds gives 6 or more.
  assert.ok(later >= 1, `${later} until 5 minutes`);
  assert.ok(later <= 3, `${later} until 5 minutes`);
  assert.deepEqual(others, { b: sameWork });
  assert.equal(last, 1);
  await rejected;
});

test('an abort ends the wait for a rate limit', async (t) => {
  await using clock = new TestClock(t, 0);
  await using claude = await standInClaude(
    `return apiError('rate_limit', 429);`,
  );
  await using plan = planOn(claude.env, clock);
  await using _work = await claude.attachTo(clock, t.signal);
  const stop = new AbortController();
  const rejected = assert.rejects(
    generateText({
      ...settings,
      model: plan.languageModel('claude-haiku-5-5'),
      abortSignal: stop.signal,
      prompt: 'a',
    }),
    { message: 'the person stopped it' },
  );
  await claude.asked('a', 1, t.signal);
  await clock.tick(1000);
  assert.deepEqual(await claude.prompts(), ['a', 'a']);

  // The clock stands still from here, so the wait cannot run out.
  stop.abort(new Error('the person stopped it'));

  await rejected;
});

test('an abort ends a call that is in flight, and the next request is answered', async (t) => {
  await using claude = await standInClaude(
    `if (ask.prompt === 'a') await until(() => false);
    return ${yes};`,
  );
  await using plan = planOn(claude.env);
  const stop = new AbortController();
  const rejected = assert.rejects(
    generateText({
      ...settings,
      model: plan.languageModel('claude-haiku-5-5'),
      abortSignal: stop.signal,
      prompt: 'a',
    }),
    { message: 'the person stopped it' },
  );
  await claude.asked('a', 1, t.signal);

  stop.abort(new Error('the person stopped it'));

  await rejected;
  assert.deepEqual(await send(plan, ['b']), { b: sameWork });
});

test('a fault that a person must clear, or that nobody knows yet, stops the send with its reason', async () => {
  const stops = async (kind: string, status: number) => {
    await using claude = await standInClaude(
      `return ask.prompt === '20' ? apiError('${kind}', ${status}) : ${yes};`,
    );
    await using plan = planOn(claude.env);
    const prompts = Array.from({ length: 500 }, (_, index) => String(index));
    const [outcome] = await Promise.allSettled([send(plan, prompts)]);
    return [
      outcome.status === 'rejected' ? String(outcome.reason) : outcome.status,
      (await claude.prompts()).length < prompts.length,
    ];
  };

  assert.deepEqual(
    [
      await stops('authentication_failed', 401),
      await stops('billing_error', 402),
      await stops('a_kind_of_next_year', 403),
      await stops('unknown', 400),
    ],
    [
      [
        'Error: Claude Code cannot answer: authentication_failed (HTTP 401)',
        true,
      ],
      ['Error: Claude Code cannot answer: billing_error (HTTP 402)', true],
      [
        'Error: Claude Code cannot answer: a_kind_of_next_year (HTTP 403)',
        true,
      ],
      ['Error: Claude Code cannot answer: unknown (HTTP 400)', true],
    ],
  );
});

test('a setting that Claude Code would not apply is refused before a host starts', async () => {
  await using claude = await standInClaude(`return ${yes};`);
  await using plan = planOn(claude.env);
  const request = {
    ...settings,
    model: plan.languageModel('claude-haiku-5-5'),
    prompt: 'a',
  };
  /** The settings that the refusal of a request names. */
  const refused = async (options: Parameters<typeof generateText>[0]) => {
    const [outcome] = await Promise.allSettled([generateText(options)]);
    return outcome.status === 'rejected' && outcome.reason instanceof z.ZodError
      ? outcome.reason.issues.flatMap((issue) =>
          (issue.code === 'unrecognized_keys' ? issue.keys : [undefined]).map(
            (key) =>
              [...issue.path, key]
                .filter((part) => part !== undefined)
                .join('.'),
          ),
        )
      : outcome;
  };

  assert.deepEqual(
    {
      temperature: await refused({ ...request, temperature: 0 }),
      topP: await refused({ ...request, topP: 0.5 }),
      seed: await refused({ ...request, seed: 1 }),
      secondMessage: await refused({
        ...settings,
        model: request.model,
        messages: [
          { role: 'user', content: 'a' },
          { role: 'user', content: 'b' },
        ],
      }),
      system: await refused({ ...request, instructions: 'You are a judge' }),
      tools: await refused({
        ...request,
        tools: { search: { inputSchema: z.object({}) } },
      }),
      noCap: await refused({ ...request, maxOutputTokens: undefined }),
      speed: await refused({
        ...request,
        providerOptions: { anthropic: { effort: 'low', speed: 'fast' } },
      }),
      beta: await refused({ ...request, headers: { 'anthropic-beta': 'x' } }),
    },
    {
      temperature: ['temperature'],
      topP: ['topP'],
      seed: ['seed'],
      secondMessage: ['prompt'],
      system: ['prompt', 'prompt.0.role', 'prompt.0.content'],
      tools: ['tools'],
      noCap: ['maxOutputTokens'],
      speed: ['providerOptions.anthropic.speed'],
      beta: ['headers.anthropic-beta'],
    },
  );
  assert.deepEqual(await claude.pids(), []);
});

test('a host that ends stops the send with its exit code, and no second one starts', async () => {
  await using claude = await standInClaude(
    `if (ask.prompt === 'b') process.exit(3);
    return ${yes};`,
  );
  await using plan = planOn(claude.env);

  await assert.rejects(send(plan, ['a', 'b', 'c']), {
    message: 'Claude Code ended (3)',
  });
  await assert.rejects(send(plan, ['d']), { message: 'Claude Code ended (3)' });
  assert.equal((await claude.pids()).length, 1);
});

test('a host that ends stops the send while a child of it still holds its stdout', async () => {
  // In a group of its own, the child outlives the stop of the host.
  await using claude = await standInClaude(
    `const { spawn } = await import('node:child_process');
    const child = spawn('sleep', ['120'], {
      detached: true,
      stdio: ['ignore', 'inherit', 'ignore'],
    });
    log({ pid: child.pid });
    process.exit(3);`,
  );
  await using plan = planOn(claude.env);

  try {
    await assert.rejects(send(plan, ['a']), {
      message: 'Claude Code ended (3)',
    });

    assert.deepEqual((await claude.pids()).map(isRunning), [false, true]);
  } finally {
    const [, child] = await claude.pids();
    if (child !== undefined) process.kill(child, 'SIGKILL');
  }
});

test('a host that says why it cannot be used and ends stops the send with that reason, also when another child of its caller ends at the same time', async (t) => {
  /** Blocks this whole process until its child `pid` has ended, so nothing here hears of the end before. */
  const blockUntilEnded = (pid: number) => {
    const limit = performance.now() + 30_000;
    for (;;) {
      const { stdout } = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], {
        encoding: 'utf8',
      });
      // Z: it ended. l: a thread of it still runs, and its end is not told yet.
      if (/^Z[^l]*$/.test(stdout.trim())) return;
      if (performance.now() > limit) throw new Error(`${pid} did not end`);
    }
  };
  /** Why the send stopped. */
  const stops = async (credential: unknown) => {
    await using claude = await standInClaude(
      '',
      `process.once('SIGUSR2', () => {
        const response = ${JSON.stringify(credential)};
        process.stdout.write(
          JSON.stringify({ type: 'control_response', response }) + '\\n',
          () => process.exit(1),
        );
      });
      createInterface({ input: process.stdin }).once('line', () => log({ prompt: 'credential' }));
      await until(() => false);`,
    );
    await using other = await new Command(
      '/bin/sh',
      ['-c', 'read go; echo done'],
      { env: process.env, clock: globalThis },
    ).start({ stdout: 'stream', stderr: 'inherit' });
    await using plan = planOn(claude.env);
    const sent = Promise.allSettled([send(plan, ['a'])]);
    await claude.asked('credential', 1, t.signal);
    const [host] = await claude.pids();
    if (host === undefined) throw new Error('No host started');

    // On Linux, the end of one child tells Node.js the end of every child. The
    // host answers and ends while the line of the other child is handled, so
    // its end is heard before its answer is read.
    const handled = once(other.stdout, 'data').then(() => {
      process.kill(host, 'SIGUSR2');
      blockUntilEnded(host);
    });
    other.stdin.write('\n');
    blockUntilEnded(other.pid);
    await handled;

    const [end] = await sent;
    return end.status === 'rejected' ? String(end.reason) : end.status;
  };

  assert.deepEqual(
    {
      noAnswer: await stops({ subtype: 'error', error: 'not signed in' }),
      key: await stops({
        subtype: 'success',
        response: { account: { apiKeySource: 'ANTHROPIC_API_KEY' } },
      }),
    },
    {
      noAnswer:
        'Error: Claude Code cannot say which credential it spends: not signed in',
      key: 'Error: Claude Code does not spend a Claude plan login: {"apiKeySource":"ANTHROPIC_API_KEY"}',
    },
  );
});

test('a host that never asks for a request is ended after a minute, and stops the send', async (t) => {
  await using clock = new TestClock(t, 0);
  await using claude = await standInClaude('', `await until(() => false);`);
  await using plan = planOn(claude.env, clock);
  const rejected = assert.rejects(send(plan, ['a']), {
    message:
      'Claude Code runs, but its mod plan-mod asked for no request in 60 seconds',
  });
  await claude.started(t.signal);

  await clock.tick(MINUTE);

  await rejected;
  await allGone(await claude.pids(), t.signal);
});

test('a host that lives but polls no more is ended after a minute, and stops the send', async (t) => {
  await using clock = new TestClock(t, 0);
  await using claude = await standInClaude(
    `setTimeout(() => {
      isPolling = false;
      dropPoll();
      logEvent('polls no more');
    }, 100);
    return ${yes};`,
  );
  await using plan = planOn(claude.env, clock);
  await send(plan, ['a']);
  claude.blockUntilLogged('polls no more');
  const rejected = assert.rejects(send(plan, ['b']), {
    message:
      'Claude Code runs, but its mod plan-mod asked for no request in 60 seconds',
  });

  // The minute starts only when the plan hears that the poll closed.
  await clock.tick(5 * MINUTE);

  await rejected;
  await allGone(await claude.pids(), t.signal);
});

test('a mod that gives up stops the send with its reason, and its host is ended', async (t) => {
  await using claude = await standInClaude(
    `await tellFailure('SyntaxError: no JSON');
    await until(() => false);`,
  );
  await using plan = planOn(claude.env);

  await assert.rejects(send(plan, ['a']), {
    message: 'The mod plan-mod gave up: SyntaxError: no JSON',
  });

  await allGone(await claude.pids(), t.signal);
});

test('a call whose poll closed before it was written goes to the next poll', async (t) => {
  await using claude = await standInClaude(
    `if (ask.prompt === 'a') setTimeout(() => {
      dropPoll();
      setTimeout(() => logEvent('dropped'), 50);
    }, 300);
    return ${yes};`,
  );
  await using plan = planOn(claude.env);
  await send(plan, ['a']);
  // The plan is asked before it can hear that the poll closed.
  claude.blockUntilLogged('dropped');

  const { content } = await plan.languageModel('claude-haiku-5-5').doGenerate({
    prompt: [{ role: 'user', content: [{ type: 'text', text: 'b' }] }],
    maxOutputTokens: settings.maxOutputTokens,
    responseFormat: { type: 'json', schema: { type: 'object' } },
    providerOptions: settings.providerOptions,
    headers: { 'user-agent': 'test' },
    abortSignal: t.signal,
  });

  assert.deepEqual(content, [{ type: 'text', text: JSON.stringify(sameWork) }]);
});

test('a host with no request for longer than a poll can last polls again, and answers the next one', async (t) => {
  await using clock = new TestClock(t, 0);
  await using claude = await standInClaude(`return ${yes};`);
  await using plan = planOn(claude.env, clock);
  await using _work = await claude.attachTo(clock, t.signal);
  await send(plan, ['a']);

  // Claude Code ends a fetch of a mod after ten minutes.
  await clock.tick(10 * MINUTE);

  assert.ok(await claude.hasLogged('idle poll ended'));
  assert.deepEqual(await send(plan, ['b']), { b: sameWork });
  assert.equal((await claude.pids()).length, 1);
});

test('a host that goes on writing its messages is not blocked by them', async () => {
  await using claude = await standInClaude(
    `const message = JSON.stringify({ type: 'keep_alive', padding: 'x'.repeat(1_000_000) });
    await new Promise((done, failed) => {
      process.stdout.write(message + '\\n', (error) => (error ? failed(error) : done()));
    });
    return ${yes};`,
  );
  await using plan = planOn(claude.env);

  assert.deepEqual(await send(plan, ['a']), { a: sameWork });
});

test('a host that ends before it says anything stops the send with its exit code', async () => {
  await using claude = await standInClaude('', `process.exit(4);`);
  await using plan = planOn(claude.env);

  await assert.rejects(send(plan, ['a']), {
    message: 'Claude Code ended (4)',
  });
});

test('without a claude program, the send stops and names it', async () => {
  await using login = await signedIn(EXTRA_USAGE_OFF);
  await using plan = planOn({
    PATH: '/nowhere',
    CLAUDE_CONFIG_DIR: login.path,
  });

  await assert.rejects(send(plan, ['a']), {
    name: 'ProgramNotFoundError',
    message: /claude.*PATH/,
  });
});

test('a disposal ends the host, and a later request starts no new one', async () => {
  await using claude = await standInClaude(`return ${yes};`);
  const plan = planOn(claude.env);
  await send(plan, ['a']);

  await plan[Symbol.asyncDispose]();

  const pids = await claude.pids();
  assert.deepEqual(pids.map(isRunning), [false]);
  await assert.rejects(send(plan, ['b']), {
    message: 'The Claude Code session was stopped',
  });
  assert.deepEqual(await claude.pids(), pids);
});

test('a disposal while the host starts ends the host and rejects the request', async (t) => {
  await using claude = await standInClaude('', `await until(() => false);`);
  const plan = planOn(claude.env);
  const rejected = assert.rejects(send(plan, ['a']), {
    message: 'The Claude Code session was stopped',
  });
  await claude.started(t.signal);

  await plan[Symbol.asyncDispose]();

  await rejected;
  assert.deepEqual((await claude.pids()).map(isRunning), [false]);
});

test('a disposal with a request in flight ends a host that ignores SIGTERM', async (t) => {
  await using claude = await standInClaude(
    `await until(() => false);`,
    stubborn,
  );
  const plan = planOn(claude.env);
  const rejected = assert.rejects(send(plan, ['a']), {
    message: 'The Claude Code session was stopped',
  });
  await claude.asked('a', 1, t.signal);

  await plan[Symbol.asyncDispose]();

  await rejected;
  assert.ok(await claude.hasLogged('SIGTERM'));
  assert.deepEqual((await claude.pids()).map(isRunning), [false]);
});

test('a disposal leaves no folder and no socket', async () => {
  await using claude = await standInClaude(`return ${yes};`);

  await using caller = await startCaller(
    claude.env,
    `import { readdir } from 'node:fs/promises';
    import { tmpdir } from 'node:os';
    const plan = planOn(process.env);
    await send(plan, ['a']);
    process.stderr.write(String((await readdir(tmpdir())).length));
    await plan[Symbol.asyncDispose]();`,
  );

  assert.equal(await caller.stderr(), '1');
  assert.equal(await caller.exitCode(), 0);
  assert.deepEqual(await readdir(caller.temporary), []);
});

test('a host that ignores SIGTERM and the end of its stdin ends when its caller is killed with a request in flight', async (t) => {
  await using claude = await standInClaude(
    `if (ask.prompt === 'b') {
      isPolling = false;
      await until(() => false);
    }
    return ${yes};`,
    stubborn,
  );
  await using caller = await startCaller(
    claude.env,
    `await send(planOn(process.env), ['a', 'b']);`,
  );
  await claude.asked('b', 1, t.signal);

  caller.kill();

  assert.equal(await caller.exitCode(), null);
  const pids = await claude.pids();
  assert.equal(pids.length, 1);
  await allGone(pids, t.signal);
  assert.ok(await claude.hasLogged('SIGTERM'));
});

test('a caller that disposes nothing still ends by itself, and the host with it', async (t) => {
  await using claude = await standInClaude(`return ${yes};`);

  await using caller = await startCaller(
    claude.env,
    `await send(planOn(process.env), ['a']);`,
  );

  assert.equal(await caller.exitCode(), 0);
  const pids = await claude.pids();
  assert.equal(pids.length, 1);
  await allGone(pids, t.signal);
});
