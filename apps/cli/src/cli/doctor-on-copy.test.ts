import assert from 'node:assert/strict';
import { once } from 'node:events';
import { watch } from 'node:fs';
import { chmod, mkdir, open as openFile, readdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';

import { open } from '@zukhruf/sqlite-open';
import z from 'zod';

import {
  BacklogRepository,
  SCHEMA_VERSION,
} from '@agent-backlog/backlog-store';

import { itemsResult, onCopyResult } from '../testing/cli-results.ts';
import { type CliHome, TestedCli } from '../testing/tested-cli.ts';

// The CLI loads the search modules only when a search runs, and a module
// boundary keeps every static import of them out of the project.
const { BacklogSearch, EMBEDDING_DIMENSIONS, StandInEmbeddingModel } =
  await import('@agent-backlog/search');

const CLI = new TestedCli(import.meta.url);

const ON_COPY = ['doctor', '--on-copy', '--json'];

function copied(detail: string) {
  return { label: 'Copy', status: 'pass', detail };
}

const BOTH_COPIED = copied('search.sqlite is copied; backlog.sqlite is copied');

const ONLY_BACKLOG_COPIED = copied(
  'search.sqlite is not made yet; backlog.sqlite is copied',
);

function backlogRead(items: number) {
  return {
    label: 'Backlog',
    status: 'pass',
    detail: `Schema ${SCHEMA_VERSION} opens; ${items} items and 0 conditions read; a new item is created`,
  };
}

/** The checks after the copy when each one passes. */
function passed({ items, texts }: { items: number; texts: number }) {
  return [
    backlogRead(items),
    { label: 'Search index', status: 'pass', detail: 'Opens' },
    { label: 'Keyword search', status: 'pass', detail: 'Finds the new item' },
    {
      label: 'Search by meaning',
      status: 'pass',
      detail: `Finds the new item; a search by meaning would send ${texts} texts to the model`,
    },
  ];
}

const STEPS = [
  'Copy',
  'Backlog',
  'Search index',
  'Keyword search',
  'Search by meaning',
];

function notRunAfter(step: string) {
  return STEPS.slice(STEPS.indexOf(step) + 1).map((label) => ({
    label,
    status: 'warn',
    detail: `Not run because "${step}" did not pass`,
  }));
}

function refusedAtBacklog(copy: ReturnType<typeof copied>, detail: string) {
  return {
    status: 1,
    report: {
      outcome: 'unusable',
      checks: [
        copy,
        { label: 'Backlog', status: 'fail', detail },
        ...notRunAfter('Backlog'),
      ],
    },
  };
}

/** Overwrites the middle leaf page of a table. */
async function damageMiddlePage(path: string, table: string): Promise<void> {
  using database = open(path);
  const pages = database
    .prepare(
      `SELECT pageno, pgsize FROM dbstat
       WHERE name = ? AND pagetype = 'leaf' ORDER BY pageno`,
    )
    .all(table);
  const { pageno, pgsize } = z
    .object({ pageno: z.number(), pgsize: z.number() })
    .parse(pages[Math.floor(pages.length / 2)]);
  database.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  await using file = await openFile(path, 'r+');
  await file.write(
    Buffer.alloc(pgsize, 0xff),
    0,
    pgsize,
    (pageno - 1) * pgsize,
  );
}

/** An empty folder of the HOME, and the environment that makes it `tmpdir()`. */
async function temporaryFolder(home: CliHome) {
  const folder = join(home.path, 'tmp');
  await mkdir(folder);
  // Node keeps its compile cache in tmpdir() too.
  return { folder, env: { TMPDIR: folder, NODE_DISABLE_COMPILE_CACHE: '1' } };
}

/** Every row of every table of the two data files. */
function storedRows(home: CliHome) {
  return ['backlog.sqlite', 'search.sqlite'].map((file) => {
    using database = open(join(home.path, '.agent-backlog', file), {
      readOnly: true,
      readBigInts: true,
    });
    return database
      .prepare(
        "SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name",
      )
      .all()
      .map(({ name }) => ({
        name,
        rows: database.prepare(`SELECT * FROM "${String(name)}"`).all(),
      }));
  });
}

type Model = ConstructorParameters<typeof BacklogSearch>[0]['model'];

/** Fills the index of the HOME with a vector of `model` for each item. */
async function embedEveryItem(home: CliHome, model: Model): Promise<void> {
  const directory = join(home.path, '.agent-backlog');
  const repository = new BacklogRepository(directory);
  try {
    const search = new BacklogSearch({
      directory,
      repository,
      model,
      clock: globalThis,
    });
    await search.similar('any', {}, 1);
  } finally {
    repository.close();
  }
}

/** Files so many items that the first pass of a new index takes seconds. */
function fileManyItems(home: CliHome): void {
  using backlog = open(join(home.path, '.agent-backlog', 'backlog.sqlite'));
  backlog.exec(`WITH RECURSIVE numbers (value) AS (
      SELECT 1 UNION ALL SELECT value + 1 FROM numbers WHERE value < 1000)
    INSERT INTO backlog_items
      (repository_id, title, description, kind, work_type)
    SELECT repository_id, 'item ' || value, hex(randomblob(500)), kind, work_type
    FROM numbers, backlog_items`);
}

test('doctor --on-copy passes each step on a filled index, counts the texts of a search by meaning, and leaves the data files and the temporary folder as they were', async (t) => {
  await using home = await CLI.home(t.signal);
  const alpha = await home.gitRepository('alpha');
  await home.filedItem(alpha, 'token expiry');
  await home.filedItem(alpha, 'docker volume');
  await embedEveryItem(home, new StandInEmbeddingModel([]).model);
  const { folder, env } = await temporaryFolder(home);
  const before = storedRows(home);

  const run = await home.agentBacklog(home.path, ON_COPY, env);

  // The two texts are the new item and the text of the search.
  assert.deepEqual(onCopyResult.parse(run.json()), {
    outcome: 'usable',
    checks: [BOTH_COPIED, ...passed({ items: 2, texts: 2 })],
  });
  assert.deepEqual(storedRows(home), before);
  assert.deepEqual(await readdir(folder), []);
});

test('doctor --on-copy fails on an index with a table that this version retired, where a search fails too, and leaves the data files as they were', async (t) => {
  await using home = await CLI.home(t.signal);
  const alpha = await home.gitRepository('alpha');
  await home.filedItem(alpha, 'token expiry');
  const search = ['items', 'list', '--query', 'expiry', '--json'];
  const working = await home.agentBacklog(alpha, search);
  assert.equal(itemsResult.parse(working.json()).items.length, 1);
  {
    using index = open(join(home.path, '.agent-backlog', 'search.sqlite'));
    index.exec(`CREATE TABLE _elt_retired (target TEXT PRIMARY KEY) STRICT;
      INSERT INTO _elt_retired VALUES ('raw_items');
      INSERT INTO zukhruf_schema_drift (name, kind, owner)
        VALUES ('_elt_retired', 'table', '@eltjs/elt-sqlite/warehouse')`);
  }
  const refused = await home.agentBacklog(alpha, search);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /_elt_retired \(table\) is removed and has 1 r/);
  const { folder, env } = await temporaryFolder(home);
  const before = storedRows(home);

  const run = await home.agentBacklog(home.path, ON_COPY, env);
  const text = await home.agentBacklog(home.path, ['doctor', '--on-copy'], env);

  const { outcome, checks } = onCopyResult.parse(JSON.parse(run.stdout));
  const refusal = checks[2];
  assert.ok(refusal);
  const { detail } = refusal;
  assert.match(detail, /_elt_retired \(table\) is removed and has 1 r/);
  assert.deepEqual(
    { status: run.status, outcome, checks },
    {
      status: 1,
      outcome: 'unusable',
      checks: [
        BOTH_COPIED,
        backlogRead(1),
        { label: 'Search index', status: 'fail', detail },
        ...notRunAfter('Search index'),
      ],
    },
  );
  assert.equal(text.status, 1);
  assert.ok(
    text.stdout
      .split('\n')
      .some((line) => line.endsWith(`Search index: ${detail}`)),
    text.stdout,
  );
  assert.deepEqual(storedRows(home), before);
  assert.deepEqual(await readdir(folder), []);
});

test('doctor --on-copy passes with no index yet and with no data files yet, and makes none', async (t) => {
  await using empty = await CLI.home(t.signal);
  await using home = await CLI.home(t.signal);
  const alpha = await home.gitRepository('alpha');
  await home.filedItem(alpha, 'token expiry');

  const noFiles = await empty.agentBacklog(empty.path, ON_COPY);
  const noIndex = await home.agentBacklog(home.path, ON_COPY);

  assert.deepEqual(onCopyResult.parse(noFiles.json()), {
    outcome: 'usable',
    checks: [
      copied('search.sqlite is not made yet; backlog.sqlite is not made yet'),
      ...passed({ items: 0, texts: 2 }),
    ],
  });
  assert.deepEqual(onCopyResult.parse(noIndex.json()), {
    outcome: 'usable',
    checks: [ONLY_BACKLOG_COPIED, ...passed({ items: 1, texts: 3 })],
  });
  assert.ok(!(await readdir(empty.path)).includes('.agent-backlog'));
  const dataFiles = await readdir(join(home.path, '.agent-backlog'));
  assert.ok(!dataFiles.includes('search.sqlite'));
});

test('doctor --on-copy passes and counts every item when the vectors are missing or of another model', async (t) => {
  await using missing = await CLI.home(t.signal);
  await using other = await CLI.home(t.signal);
  for (const home of [missing, other]) {
    const alpha = await home.gitRepository('alpha');
    await home.filedItem(alpha, 'token expiry');
    await home.filedItem(alpha, 'docker volume');
    await home.filedItem(alpha, 'slow typecheck');
  }
  // With no key, a keyword search leaves each item without a vector.
  const byWords = await missing.agentBacklog(missing.path, [
    ...['items', 'list', '--all', '--query', 'expiry', '--json'],
  ]);
  assert.equal(byWords.status, 0, byWords.stderr);
  await embedEveryItem(other, {
    specificationVersion: 'v4',
    provider: 'openrouter',
    modelId: 'the-model-before',
    maxEmbeddingsPerCall: undefined,
    supportsParallelCalls: true,
    doEmbed: async ({ values }) => ({
      embeddings: values.map(() =>
        Array.from({ length: EMBEDDING_DIMENSIONS }, () => 1),
      ),
      warnings: [],
    }),
  });

  const runs = await Promise.all(
    [missing, other].map((home) => home.agentBacklog(home.path, ON_COPY)),
  );

  const threeItemsTheNewOneAndTheText = {
    outcome: 'usable',
    checks: [BOTH_COPIED, ...passed({ items: 3, texts: 5 })],
  };
  assert.deepEqual(
    runs.map((run) => onCopyResult.parse(run.json())),
    [threeItemsTheNewOneAndTheText, threeItemsTheNewOneAndTheText],
  );
});

test('doctor --on-copy refuses a stored item whose kind this version does not know, on an index that is up to date', async (t) => {
  await using home = await CLI.home(t.signal);
  const alpha = await home.gitRepository('alpha');
  await home.filedItem(alpha, 'token expiry');
  await embedEveryItem(home, new StandInEmbeddingModel([]).model);
  {
    using backlog = open(join(home.path, '.agent-backlog', 'backlog.sqlite'));
    // Without the trigger the item keeps its version, so no pass reads it.
    backlog.exec(`PRAGMA ignore_check_constraints = ON;
      DROP TRIGGER backlog_items_touch;
      UPDATE backlog_items SET kind = 'idea'`);
  }

  const run = await home.agentBacklog(home.path, ON_COPY);

  assert.deepEqual(
    { status: run.status, report: onCopyResult.parse(JSON.parse(run.stdout)) },
    refusedAtBacklog(BOTH_COPIED, 'Unexpected backlog kind: idea'),
  );
});

test('doctor --on-copy refuses a stored condition with a check state that this version does not know', async (t) => {
  await using home = await CLI.home(t.signal);
  const alpha = await home.gitRepository('alpha');
  await home.filedItem(alpha, 'token expiry', [
    ...['--published', 'zod@>=99.0.0'],
  ]);
  {
    using backlog = open(join(home.path, '.agent-backlog', 'backlog.sqlite'));
    backlog.exec(`PRAGMA ignore_check_constraints = ON;
      INSERT OR REPLACE INTO published_checks (condition_id, state, detail)
      SELECT id, 'perhaps', 'none' FROM published_conditions`);
  }

  const run = await home.agentBacklog(home.path, ON_COPY);

  assert.deepEqual(
    { status: run.status, report: onCopyResult.parse(JSON.parse(run.stdout)) },
    refusedAtBacklog(ONLY_BACKLOG_COPIED, 'Unexpected check state: perhaps'),
  );
});

test('doctor --on-copy refuses a damaged page of the items, on an index that is up to date', async (t) => {
  await using home = await CLI.home(t.signal);
  await home.filedItem(await home.gitRepository('alpha'), 'token expiry');
  fileManyItems(home);
  await embedEveryItem(home, new StandInEmbeddingModel([]).model);
  const path = join(home.path, '.agent-backlog', 'backlog.sqlite');
  await damageMiddlePage(path, 'backlog_items');

  const run = await home.agentBacklog(home.path, ON_COPY);

  assert.deepEqual(
    { status: run.status, report: onCopyResult.parse(JSON.parse(run.stdout)) },
    refusedAtBacklog(BOTH_COPIED, 'database disk image is malformed'),
  );
});

test('doctor --on-copy refuses rows that every reader takes and that break a constraint or a foreign key', async (t) => {
  const cases = [
    {
      damage: `PRAGMA ignore_check_constraints = ON;
        UPDATE until_conditions SET text = ' '`,
      reason:
        'The integrity check found: CHECK constraint failed in until_conditions',
    },
    {
      damage: 'PRAGMA foreign_keys = OFF; DELETE FROM repositories',
      // The rows of backlog_items and filed_items.
      reason: 'Foreign key violations: 2',
    },
  ];

  const runs = await Promise.all(
    cases.map(async ({ damage }) => {
      await using home = await CLI.home(t.signal);
      const alpha = await home.gitRepository('alpha');
      await home.filedItem(alpha, 'token expiry', ['--event', 'a release']);
      {
        using backlog = open(
          join(home.path, '.agent-backlog', 'backlog.sqlite'),
        );
        backlog.exec(damage);
      }
      return await home.agentBacklog(home.path, ON_COPY);
    }),
  );

  assert.deepEqual(
    runs.map((run) => ({
      status: run.status,
      report: onCopyResult.parse(JSON.parse(run.stdout)),
    })),
    cases.map(({ reason }) => refusedAtBacklog(ONLY_BACKLOG_COPIED, reason)),
  );
});

test('doctor --on-copy gives no verdict, exit 75, when the temporary folder is missing or cannot be written', async (t) => {
  await using home = await CLI.home(t.signal);
  await home.filedItem(await home.gitRepository('alpha'), 'token expiry');
  const { folder } = await temporaryFolder(home);
  await chmod(folder, 0o500);
  const cases = [
    {
      TMPDIR: join(home.path, 'missing'),
      message: 'ENOENT: no such file or directory',
    },
    { TMPDIR: folder, message: 'EACCES: permission denied' },
  ];

  const runs = await Promise.all(
    cases.map(async ({ TMPDIR }) => {
      const env = { TMPDIR, NODE_DISABLE_COMPILE_CACHE: '1' };
      const json = await home.agentBacklog(home.path, ON_COPY, env);
      const text = await home.agentBacklog(
        home.path,
        ['doctor', '--on-copy'],
        env,
      );
      return {
        json: {
          status: json.status,
          report: onCopyResult.parse(JSON.parse(json.stdout)),
        },
        text: {
          status: text.status,
          saysNoVerdict: text.stdout.includes('No verdict: '),
        },
      };
    }),
  );

  assert.deepEqual(
    runs,
    cases.map(({ TMPDIR, message }) => ({
      json: {
        status: 75,
        report: {
          outcome: 'no-verdict',
          checks: [
            {
              label: 'Copy',
              status: 'warn',
              detail: `${message}, mkdtemp '${TMPDIR}/agent-backlog-on-copy-XXXXXX'`,
            },
            ...notRunAfter('Copy'),
          ],
        },
      },
      text: { status: 75, saysNoVerdict: true },
    })),
  );
});

test('doctor --on-copy gives no verdict, exit 75, when a data file cannot be copied', async (t) => {
  await using home = await CLI.home(t.signal);
  await home.filedItem(await home.gitRepository('alpha'), 'token expiry');
  await chmod(join(home.path, '.agent-backlog', 'backlog.sqlite'), 0o000);

  const { status, stdout } = await home.agentBacklog(home.path, ON_COPY);

  const { outcome, checks } = onCopyResult.parse(JSON.parse(stdout));
  assert.deepEqual(
    { status, outcome, labels: checks.map(({ label }) => label) },
    {
      status: 75,
      outcome: 'no-verdict',
      labels: ['Copy', ...notRunAfter('Copy').map(({ label }) => label)],
    },
  );
  assert.match(String(checks[0]?.detail), /backlog\.sqlite" cannot be opened/);
});

test('doctor --on-copy refuses AGENT_BACKLOG_URL with one line that names the command to run', async (t) => {
  await using home = await CLI.home(t.signal);

  const { status, stdout, stderr } = await home.agentBacklog(
    home.path,
    ['doctor', '--on-copy'],
    { AGENT_BACKLOG_URL: 'http://127.0.0.1:1' },
  );

  assert.deepEqual(
    { status, stdout, stderr },
    {
      status: 2,
      stdout: '',
      stderr:
        '--on-copy reads the data files of this machine, but AGENT_BACKLOG_URL is set. On the machine that has the files, run: env -u AGENT_BACKLOG_URL agent-backlog doctor --on-copy\n',
    },
  );
});

test('doctor --on-copy sends no request, with and without a key, where a search by meaning asks for the model', async (t) => {
  await using home = await CLI.home(t.signal);
  const alpha = await home.gitRepository('alpha');
  await home.filedItem(alpha, 'token expiry');
  // A proxy that takes every request of the CLI and lets none leave.
  const asked: (string | undefined)[] = [];
  await using proxy = createServer();
  proxy.on('connect', (request, socket) => {
    asked.push(request.url);
    socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  const { port } = z.object({ port: z.number() }).parse(proxy.address());
  const throughProxy = {
    NODE_USE_ENV_PROXY: '1',
    HTTPS_PROXY: `http://127.0.0.1:${port}`,
    NO_PROXY: undefined,
    no_proxy: undefined,
  };

  const runs = await Array.fromAsync([undefined, 'a-key'], (key) =>
    home.agentBacklog(home.path, ON_COPY, {
      ...throughProxy,
      OPENROUTER_API_KEY: key,
    }),
  );
  const askedByDoctor = [...asked];
  await home.agentBacklog(alpha, ['items', 'list', '--similar', 'expiry'], {
    ...throughProxy,
    OPENROUTER_API_KEY: 'a-key',
  });

  assert.deepEqual(
    runs.map((run) => onCopyResult.parse(run.json()).outcome),
    ['usable', 'usable'],
  );
  assert.deepEqual(askedByDoctor, []);
  assert.deepEqual([...new Set(asked)], ['openrouter.ai:443']);
});

test('doctor --on-copy that gets SIGTERM or SIGINT while it works on the copy ends by it and leaves no copy', async (t) => {
  await using terminated = await CLI.home(t.signal);
  await using interrupted = await CLI.home(t.signal);
  const cases = [
    { home: terminated, signal: 'SIGTERM' },
    { home: interrupted, signal: 'SIGINT' },
  ] as const;

  const ends = await Promise.all(
    cases.map(async ({ home, signal }) => {
      await home.filedItem(await home.gitRepository('alpha'), 'token expiry');
      fileManyItems(home);
      const { folder, env } = await temporaryFolder(home);
      const watcher = watch(folder);
      try {
        const copyMade = once(watcher, 'change', { signal: t.signal });
        await using doctor = await home
          .command(home.path, ON_COPY, env)
          .start({ stdin: 'ignore', signal: t.signal });
        await copyMade;
        const copies = await readdir(folder);
        doctor.signal(signal);
        const end = await doctor.ended;
        return {
          signal: end.signal,
          copies: copies.length,
          left: await readdir(folder),
        };
      } finally {
        watcher.close();
      }
    }),
  );

  assert.deepEqual(ends, [
    { signal: 'SIGTERM', copies: 1, left: [] },
    { signal: 'SIGINT', copies: 1, left: [] },
  ]);
});
