import assert from 'node:assert/strict';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { access, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { TemporaryFiles } from '@zukhruf/fs';

import {
  TwoCallers,
  judgeBatch,
  standInHost,
} from '../src/testing/judge-batch.ts';
import { batchIn } from '../src/testing/stand-in-claude.ts';

const EXTRA_USAGE_OFF = '{"oauthAccount":{"hasExtraUsageEnabled":false}}';
const EXTRA_USAGE_ON = '{"oauthAccount":{"hasExtraUsageEnabled":true}}';

test('a job gives one result for each request, in the order of the requests', async () => {
  await using folder = await new TemporaryFiles().directory('judge-');
  const send = judgeBatch(
    folder.path,
    await standInHost(
      folder.path,
      `reply(JSON.stringify({ rationale: [ask.model, ask.effort, ask.maxTokens, ask.prompt].join(' '), score: 1 }));`,
    ),
  );

  const results = await send([
    { id: 'b', prompt: 'first\u2028line' },
    { id: 'a', prompt: 'größer?' },
  ]);

  assert.deepEqual(
    results.map((result) => [
      result.id,
      result.status === 'succeeded' && {
        output: result.output,
        input: result.usage.inputTokens,
        finish: result.finishReason,
      },
    ]),
    [
      [
        'b',
        {
          output: {
            rationale: 'claude-haiku-5-5 low 4096 first\u2028line',
            score: 1,
          },
          input: 346,
          finish: 'stop',
        },
      ],
      [
        'a',
        {
          output: { rationale: 'claude-haiku-5-5 low 4096 größer?', score: 1 },
          input: 346,
          finish: 'stop',
        },
      ],
    ],
  );
});

test('a host that dies in mid-job is started again and asks no finished request twice', async () => {
  await using folder = await new TemporaryFiles().directory('judge-');
  const died = JSON.stringify(join(folder.path, 'died'));
  const send = judgeBatch(
    folder.path,
    await standInHost(
      folder.path,
      `if (id === 'second' && !existsSync(${died})) {
        writeFileSync(${died}, '');
        process.kill(process.pid, 'SIGKILL');
      }
      reply('{"rationale":"","score":1}');`,
    ),
  );

  const results = await send([
    { id: 'first', prompt: '1' },
    { id: 'second', prompt: '2' },
    { id: 'third', prompt: '3' },
  ]);

  assert.deepEqual(
    results.map(({ id, status }) => [id, status]),
    [
      ['first', 'succeeded'],
      ['second', 'succeeded'],
      ['third', 'succeeded'],
    ],
  );
  assert.equal(
    await readFile(join(folder.path, 'asked.txt'), 'utf8'),
    'host\nfirst\nhost\nsecond\nthird\n',
  );
});

test('while its host runs, a job stays pending with its counts and gets no second host', async () => {
  await using folder = await new TemporaryFiles().directory('judge-');
  const go = join(folder.path, 'go');
  const counts: unknown[] = [];
  const send = judgeBatch(
    folder.path,
    await standInHost(
      folder.path,
      `if (id === 'refused') write({ isAnswered: false, reason: 'refused' });
      if (id === 'good') reply('{"rationale":"","score":1}');
      if (id === 'slow') {
        const deadline = Date.now() + 20_000;
        while (!existsSync(${JSON.stringify(go)}) && Date.now() < deadline);
        reply('{"rationale":"","score":1}');
      }`,
    ),
    (progress) => {
      if (progress.kind !== 'status') return;
      counts.push(progress.counts);
      if (progress.counts?.pending === 1) writeFileSync(go, '');
    },
  );

  const results = await send(
    ['refused', 'good', 'slow'].map((id) => ({ id, prompt: id })),
  );

  assert.deepEqual(
    results.map(({ status }) => status),
    ['failed', 'succeeded', 'succeeded'],
  );
  assert.deepEqual(counts.at(-1), {
    total: 3,
    pending: 1,
    completed: 1,
    failed: 1,
  });
  assert.equal(
    await readFile(join(folder.path, 'asked.txt'), 'utf8'),
    'host\nrefused\ngood\nslow\n',
  );
});

test('two status calls at once start one new host for a job whose host ended', async () => {
  await using folder = await new TemporaryFiles().directory('judge-');
  const ended = join(folder.path, 'ended');
  const send = judgeBatch(
    folder.path,
    await standInHost(
      folder.path,
      `if (!existsSync(${JSON.stringify(ended)})) {
        writeFileSync(${JSON.stringify(ended)}, '');
        process.exit(1);
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
      reply('{"rationale":"","score":1}');`,
    ),
    undefined,
    TwoCallers,
  );

  await send([{ id: 'a', prompt: '1' }]);

  assert.equal(
    await readFile(join(folder.path, 'asked.txt'), 'utf8'),
    'host\nhost\na\n',
  );
});

test('a request whose row is empty or has another shape is asked again', async () => {
  await using folder = await new TemporaryFiles().directory('judge-');
  const spoiled = JSON.stringify(join(folder.path, 'spoiled-'));
  const send = judgeBatch(
    folder.path,
    await standInHost(
      folder.path,
      `const spoiled = { empty: '', shapeless: '{}' }[id];
      if (spoiled !== undefined && !existsSync(${spoiled} + id)) {
        writeFileSync(${spoiled} + id, '');
        writeFileSync(row + '.json', spoiled);
        continue;
      }
      reply('{"rationale":"","score":1}');`,
    ),
  );

  const results = await send([
    { id: 'empty', prompt: '1' },
    { id: 'shapeless', prompt: '2' },
    { id: 'whole', prompt: '3' },
  ]);

  assert.deepEqual(
    results.map(({ id, status }) => [id, status]),
    [
      ['empty', 'succeeded'],
      ['shapeless', 'succeeded'],
      ['whole', 'succeeded'],
    ],
  );
  assert.equal(
    await readFile(join(folder.path, 'asked.txt'), 'utf8'),
    'host\nwhole\nhost\nempty\nshapeless\n',
  );
});

test('an error that a person must clear fails the job with its reason and starts no second host', async () => {
  await using folder = await new TemporaryFiles().directory('judge-');
  const ends: string[] = [];
  const send = judgeBatch(
    folder.path,
    await standInHost(
      folder.path,
      `if (id === 'b') {
        writeFileSync(job + '/stop.json', JSON.stringify({ isAnswered: false, reason: 'api-error', status: 401, error: 'authentication_failed', usage }));
        process.exit();
      }
      reply('{"rationale":"","score":1}');`,
    ),
    (progress) => {
      if (progress.kind === 'ended') ends.push(progress.batch);
    },
  );

  const results = await send([
    { id: 'a', prompt: '1' },
    { id: 'b', prompt: '2' },
  ]);

  const [batch = ''] = ends;
  assert.deepEqual(
    results.map((result) => [
      result.id,
      result.status === 'failed' ? result.error.message : result.status,
    ]),
    [
      ['a', 'succeeded'],
      [
        'b',
        `Batch ${batch} ended as failed with no result for request b: the host stopped on authentication_failed (HTTP 401): ${join(folder.path, 'jobs', batch)}`,
      ],
    ],
  );
  assert.equal(
    await readFile(join(folder.path, 'asked.txt'), 'utf8'),
    'host\na\n',
  );
});

test('three hosts that end with no new row fail the job with its last error, and the finished rows are still given', async () => {
  await using folder = await new TemporaryFiles().directory('judge-');
  const ends: string[] = [];
  const send = judgeBatch(
    folder.path,
    await standInHost(
      folder.path,
      `if (id === 'b') {
        writeFileSync(job + '/last-error.json', JSON.stringify({ isAnswered: false, reason: 'aborted', usage }));
        process.exit(1);
      }
      reply('{"rationale":"","score":1}');`,
    ),
    (progress) => {
      if (progress.kind === 'ended') ends.push(progress.status.status);
    },
  );

  const results = await send([
    { id: 'a', prompt: '1' },
    { id: 'b', prompt: '2' },
  ]);

  assert.deepEqual(ends, ['failed']);
  // The first host answered one request, so it is not one of the three.
  assert.equal(
    await readFile(join(folder.path, 'asked.txt'), 'utf8'),
    'host\na\nhost\nhost\nhost\n',
  );
  assert.deepEqual(
    results.map(({ id, status }) => [id, status]),
    [
      ['a', 'succeeded'],
      ['b', 'failed'],
    ],
  );
  assert.match(
    results
      .map((result) => (result.status === 'failed' ? result.error.message : ''))
      .join(''),
    /: 3 hosts ended with no new row, the last error aborted: \S+$/,
  );
});

test('a host program that does not exist fails the job instead of stopping the send', async () => {
  await using folder = await new TemporaryFiles().directory('judge-');
  const send = judgeBatch(folder.path, [join(folder.path, 'no-such-program')]);

  const results = await send([{ id: 'a', prompt: '1' }]);

  assert.deepEqual(
    results.map(({ id, status }) => [id, status]),
    [['a', 'failed']],
  );
});

test('a job whose folder is gone fails and leaves no reference that stops the next judge run', async () => {
  await using folder = await new TemporaryFiles().directory('judge-');
  const send = judgeBatch(
    folder.path,
    await standInHost(folder.path, 'process.exit(1);'),
    ({ kind }) => {
      if (kind === 'started')
        rmSync(join(folder.path, 'jobs'), { recursive: true });
    },
  );

  const results = await send([{ id: 'a', prompt: '1' }]);

  assert.deepEqual(
    results.map(({ id, status }) => [id, status]),
    [['a', 'failed']],
  );
  await assert.rejects(access(join(folder.path, 'judge.batch.json')), {
    code: 'ENOENT',
  });
});

test('a reply that is not the bare JSON of the schema is failed, with its reason', async () => {
  await using folder = await new TemporaryFiles().directory('judge-');
  const send = judgeBatch(
    folder.path,
    await standInHost(
      folder.path,
      `if (id === 'around') reply('Here you go: {"rationale":"","score":1}');
      if (id === 'cut') reply('{"rationale":"The tick');
      if (id === 'no-schema') write({ isAnswered: true, text: '{"rationale":"","score":1}', usage, isSchemaApplied: false });
      if (id === 'api') write({ isAnswered: false, reason: 'api-error', status: 400, error: 'invalid_request', usage });
      if (id === 'empty') write({ isAnswered: false, reason: 'empty-reply', usage });
      if (id === 'good') reply('{"rationale":"","score":1}');`,
    ),
  );

  const results = await send(
    ['around', 'cut', 'no-schema', 'api', 'empty', 'good'].map((id) => ({
      id,
      prompt: id,
    })),
  );

  assert.deepEqual(
    results.map((result) => [
      result.id,
      result.status === 'failed' ? result.error.message : result.status,
    ]),
    [
      ['around', 'not JSON: Here you go: {"rationale":"","score":1}'],
      ['cut', 'not JSON: {"rationale":"The tick'],
      ['no-schema', 'schema not applied'],
      ['api', 'invalid_request'],
      ['empty', 'empty-reply'],
      ['good', 'succeeded'],
    ],
  );
});

test('a request with a setting that the mod cannot apply starts no host', async () => {
  await using folder = await new TemporaryFiles().directory('judge-');
  const send = judgeBatch(
    folder.path,
    await standInHost(folder.path, `reply('{"rationale":"","score":1}');`),
  );

  await assert.rejects(
    send([{ id: 'a', prompt: '1', temperature: 0 }]),
    /temperature/,
  );

  await assert.rejects(access(join(folder.path, 'asked.txt')), {
    code: 'ENOENT',
  });
});

test('a host is told to talk to Anthropic itself and gets no other credential, whatever its caller names', async () => {
  await using folder = await new TemporaryFiles().directory('judge-', {
    files: { '.claude.json': EXTRA_USAGE_OFF },
  });
  const send = judgeBatch(
    folder.path,
    await standInHost(
      folder.path,
      `const flag = JSON.parse(process.argv[process.argv.indexOf('--settings') + 1]);
      const spent = Object.keys(process.env).filter((name) => /^(ANTHROPIC_A|CLAUDE_CODE_USE_|CLAUDE_CODE_OAUTH_)/.test(name));
      reply(JSON.stringify({ rationale: [flag.env.ANTHROPIC_BASE_URL, ...spent].join(' '), score: 1 }));`,
    ),
    undefined,
    batchIn({
      ...process.env,
      CLAUDE_CONFIG_DIR: folder.path,
      ANTHROPIC_BASE_URL: 'http://pool',
      ANTHROPIC_API_KEY: 'a-key-that-must-not-be-spent',
      ANTHROPIC_AUTH_TOKEN: 'a-token-that-must-not-be-spent',
      CLAUDE_CODE_OAUTH_TOKEN: 'a-login-that-must-not-be-spent',
      CLAUDE_CODE_USE_BEDROCK: '1',
      CLAUDE_CODE_USE_VERTEX: '1',
      CLAUDE_CODE_USE_FOUNDRY: '1',
    }),
  );

  const results = await send([{ id: 'a', prompt: '1' }]);

  // Claude Code takes this flag before the user's settings and the environment.
  assert.deepEqual(
    results.map((result) => result.status === 'succeeded' && result.output),
    [{ rationale: 'https://api.anthropic.com', score: 1 }],
  );
});

test('no job starts unless the record of the login says that paid extra usage is off, and the next send is free to start', async () => {
  /** Why a send was refused, what it left in the folder, and how the next one ends. */
  const refusal = async (record: string | undefined) => {
    await using folder = await new TemporaryFiles().directory('judge-');
    const path = join(folder.path, '.claude.json');
    if (record !== undefined) writeFileSync(path, record);
    const send = judgeBatch(
      folder.path,
      await standInHost(folder.path, `reply('{"rationale":"","score":1}');`),
      undefined,
      batchIn({ ...process.env, CLAUDE_CONFIG_DIR: folder.path }),
    );
    const requests = [{ id: 'a', prompt: '1' }];

    const [refused] = await Promise.allSettled([send(requests)]);
    const left = ['asked.txt', 'jobs', 'judge.batch.json'].filter((name) =>
      existsSync(join(folder.path, name)),
    );
    writeFileSync(path, EXTRA_USAGE_OFF);
    const [next] = await send(requests);
    return {
      why:
        refused.status === 'rejected' &&
        String(refused.reason).replace(path, '<record>'),
      left,
      next: next?.status,
    };
  };
  const refusedFor = (why: string) => ({
    why: `ModelCallError: ${why}`,
    left: [],
    next: 'succeeded',
  });
  const unknown = (why: string) =>
    refusedFor(
      `Cannot tell whether the Claude login of this machine has paid extra usage on: <record> ${why}. Sign in with "claude auth login".`,
    );

  assert.deepEqual(
    {
      on: await refusal(EXTRA_USAGE_ON),
      missing: await refusal(undefined),
      broken: await refusal('person@example.com'),
      signedOut: await refusal('{}'),
    },
    {
      on: refusedFor(
        'The Claude login of this machine has paid extra usage on (<record>): a run past the plan limit would be billed. Switch it off at https://claude.ai/settings/usage, then sign in again with "claude auth login".',
      ),
      missing: unknown('is missing'),
      broken: unknown('is not JSON'),
      signedOut: unknown('does not say'),
    },
  );
});

test('a host that ended is not started again once extra usage is on, and its job goes on when it is off', async () => {
  await using folder = await new TemporaryFiles().directory('judge-', {
    files: { '.claude.json': EXTRA_USAGE_OFF },
  });
  const record = join(folder.path, '.claude.json');
  const ended = JSON.stringify(join(folder.path, 'ended'));
  const send = judgeBatch(
    folder.path,
    await standInHost(
      folder.path,
      `if (id === 'second' && !existsSync(${ended})) {
        writeFileSync(${ended}, '');
        writeFileSync(${JSON.stringify(record)}, ${JSON.stringify(EXTRA_USAGE_ON)});
        process.exit(1);
      }
      reply('{"rationale":"","score":1}');`,
    ),
    undefined,
    batchIn({ ...process.env, CLAUDE_CONFIG_DIR: folder.path }),
  );
  const requests = [
    { id: 'first', prompt: '1' },
    { id: 'second', prompt: '2' },
  ];

  await assert.rejects(send(requests), /has paid extra usage on/);
  assert.equal(
    await readFile(join(folder.path, 'asked.txt'), 'utf8'),
    'host\nfirst\n',
  );
  writeFileSync(record, EXTRA_USAGE_OFF);
  const results = await send(requests);

  assert.deepEqual(
    results.map(({ id, status }) => [id, status]),
    [
      ['first', 'succeeded'],
      ['second', 'succeeded'],
    ],
  );
  assert.equal(
    await readFile(join(folder.path, 'asked.txt'), 'utf8'),
    'host\nfirst\nhost\nsecond\n',
  );
});
