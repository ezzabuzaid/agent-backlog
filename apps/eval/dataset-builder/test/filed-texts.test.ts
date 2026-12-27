import assert from 'node:assert/strict';
import {
  cp,
  mkdir,
  readFile,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { MtebLayout } from '@capricious/collections';
import { DirFileSystem, TemporaryFiles } from '@zukhruf/fs';
import { Command } from '@zukhruf/process';

import { BacklogRepository } from '@agent-backlog/backlog-store';

// What stands after the first line of a ticket that is not proven. Each has the
// form of a later note, so it ends the text, also when it was filed.
const endings = [
  '\n\n2026-12-21 it runs.',
  '\n2026-12-21 it runs.',
  '\n\nUPDATE 2026-12-21: it runs.',
  '\nUPDATE 2026-12-21: it runs.',
  '\nUPDATE (Ezz 2026-12-21): it runs.',
  '\nTriage 2026-12-21: it runs.',
  '\nTriage (Ezz 2026-12-21): it runs.',
  '\n\nClosed: it runs.',
  '\nCLOSED (session 78d47b72): it runs.',
  '\nDone when it runs.',
  '\nFixed: it runs.',
  '\nShipped: it runs.',
  '\nResolved: it runs.',
  '\nDuplicate, so it is dropped.',
  '\nSuperseded: it runs.',
  '\nMerged: it runs.',
  '\nFolded: it runs.',
  '\nConsolidated: it runs.',
  '\n- Shipped: it runs.',
  '\n* Shipped: it runs.',
  '\n> Shipped: it runs.',
  '\n1. Shipped: it runs.',
  '\nIt is a duplicate #2.',
  '\nIt was closed as #2.',
  '\nIt was superseded by #2.',
  '\nIt was merged from #2.',
  '\nIt was fixed in #2.',
  '\nIt was folded into #2.',
  '\nIt is a duplicate of #2.',
  '\nIt was folded to #2.',
  '\nIt was consolidated with #2.',
  ' CLOSED 2026-12-21: it runs.',
  ' Closed 2026-12-21: it runs.',
  ' UPDATE 2026-12-21: it runs.',
  ' Update 2026-12-21: it runs.',
  ' PROGRESS 2026-12-21: it runs.',
  ' Progress 2026-12-21: it runs.',
  ' NOTE 2026-12-21: it runs.',
  ' STATUS 2026-12-21: it runs.',
  ' STATE 2026-12-21: it runs.',
  ' SCOPE 2026-12-21: it runs.',
  ' DECIDED 2026-12-21: it runs.',
  ' DECISION 2026-12-21: it runs.',
  ' RULING 2026-12-21: it runs.',
  ' VERDICT 2026-12-21: it runs.',
  ' CORRECTION 2026-12-21: it runs.',
  ' CONFIRMED 2026-12-21: it runs.',
  ' LANDED 2026-12-21: it runs.',
  ' COMMITTED 2026-12-21: it runs.',
  ' PASSED 2026-12-21: it runs.',
  ' RETEST 2026-12-21: it runs.',
  ' SURVEY 2026-12-21: it runs.',
  ' RESEARCH 2026-12-21: it runs.',
  ' PROBE 2026-12-21: it runs.',
  ' DONE (2026-12-21): it runs.',
  ' DONE: 2026-12-21, it runs.',
  ' DONE - 2026-12-21, it runs.',
  ' DONE on 2026-12-21: it runs.',
  ' DONE e3289515 2026-12-21: it runs.',
  ' DONE (Ezz, 2026-12-21): it runs.',
  ' DECIDED: Ezz 2026-12-21: it runs.',
  ' (DONE 2026-12-21: it runs.)',
  ' — DONE 2026-12-21: it runs.',
  ' NOTE 2026-12-21: it runs. CLOSED 2026-12-22.',
  ' NOTE 2026-12-21: it runs.\nIt was CLOSED 2026-12-22.',
  ' CLOSED 2026-12-21: it runs.\nShipped: it runs.',
  '\nShipped: it runs.\nIt was CLOSED 2026-12-21.',
  ' ROOT CAUSE CONFIRMED 2026-12-21: it runs.',
  ' FIX LANDED 2026-12-21: it runs.',
  ' PART A DONE 2026-12-21: it runs.',
  ' **ROOT CAUSE CONFIRMED 2026-12-21: it runs.**',
  '\nBACK IN LAUNCH SCOPE 2026-12-21: it runs.',
  '\n- BACK IN LAUNCH SCOPE 2026-12-21: it runs.',
];
const firstEnding = 30;

// The words before a dated status, and what stays of them.
const headings = [
  ['Does it run? FIX LANDED', 'Does it run?'],
  ['It stopped! FIX LANDED', 'It stopped!'],
  ['It breaks the CLI DONE', 'It breaks the CLI'],
  ['It stopped — DONE', 'It stopped'],
  ['It stopped — FIX LANDED', 'It stopped — FIX'],
  ['It reads export.CSV DONE', 'It reads export.CSV'],
  ['It stopped. STEP 1 DONE', 'It stopped. STEP 1'],
  ['It stopped. Fix LANDED', 'It stopped. Fix'],
] as const;
const firstHeading = 17;

// Filed before the backlog kept the text of a filing, so what proves one is
// that nothing changed since, or the command that filed it.
const oldTickets = [
  {
    id: 1,
    title: 'Keep the nightly import alive',
    description: 'It stops at night.\n\nSeen 2026-12-01 on the Mac.',
    changed: false,
  },
  {
    id: 2,
    title: 'Hide the token; also asked in #7',
    description:
      'The log shows it.\n#7 asks for the same.\n\nDuplicates of it stand in each line, not before 2026-12-01.\n\nUPDATE (Ezz 2026-12-19): it is gone.\n\nThe log is clean.',
    changed: true,
  },
  {
    id: 3,
    title: 'Move the docs',
    description:
      'Two sites hold them.\nOne is old.\n\nNobody reads it.\n\n\n**Done**: one site is left.\n\nIt has all.',
    changed: true,
  },
  {
    id: 4,
    title: 'Load the login page',
    description: 'Fixed in the release.\n\nThe page was slow.',
    changed: true,
  },
  {
    id: 5,
    title: 'Fill the footer',
    description:
      'It is empty.\n\nIt has no version; merged from #3: it has no date.',
    changed: true,
  },
  {
    id: 6,
    title: 'Send the upload again (duplicate of #2)',
    description: 'Wait a second.\nIt is sent twice now.',
    changed: true,
  },
  {
    id: 7,
    title: 'Mask the token',
    description: 'It is in the log.\n\nDuplicate of #2.',
    changed: true,
  },
  {
    id: 8,
    title: 'Count the reports (seen in two runs; same ask as #2)',
    description: 'One is lost.',
    changed: true,
  },
  {
    id: 9,
    title: '[SUPERSEDED by semantic-layer #3]: trace the calls',
    description: 'No package has it.',
    changed: true,
  },
  {
    id: 10,
    title: 'Duplicate wake delivery (fixed by #5), seen again',
    description: 'It wakes two times.',
    changed: true,
  },
  {
    id: 11,
    title: 'Remove what was merged in #6',
    description: 'It is unused.',
    changed: true,
  },
  {
    id: 12,
    title: 'Stop the wake (duplicate of #10)',
    description: 'It wakes again.',
    changed: false,
  },
  {
    id: 13,
    title: 'Trace each call, merged into #9.',
    description: 'It is slow.\n\nDuplicate of #9.',
    changed: true,
  },
  {
    id: 14,
    title: 'Superseded by #4: wait for the upload',
    description: 'Wait for a minute.\nIt came.',
    changed: true,
  },
  {
    id: 15,
    title: 'Read the log',
    description:
      'It was seen on 2026-12-06 and fixed 2026-12-07.\nIt is DONE at last, and a CLOSED door since May, 2026-12-08.\nIt was UNFIXED 2026-12-09, as NOTES 2026-12-10 say in a NOTE before May, 2026-12-11.',
    changed: true,
  },
  {
    id: 16,
    title: 'Read the log again',
    description: 'It is not DONE yet. DONE 2026-12-21: it runs.',
    changed: true,
  },
  ...headings.map(([words], index) => ({
    id: firstHeading + index,
    title: 'Fix the export',
    description: `${words} 2026-12-21: it runs.`,
    changed: true,
  })),
  ...endings.map((ending, index) => ({
    id: firstEnding + index,
    title: 'Fix the import',
    description: `It is broken.${ending}\nIt is gone.`,
    changed: true,
  })),
];

const filing = [
  `agent-backlog items create --title "Send the upload again (duplicate of #2)" --description "Wait a second.\nThen send it again."`,
  `agent-backlog items create --title "Superseded by #4: wait for the upload" --description "Wait for a minute.\nThen look."`,
].join(' && ');

// Copied from transcript() of duplicate-judge.test.ts; this copy writes one
// call. #9556 extracts every copy.
function transcript(timestamp: string): string {
  const sessionId = '7f1c2a90-0000-4000-8000-0000000000e1';
  const common = {
    isSidechain: false,
    userType: 'external',
    entrypoint: 'cli',
    cwd: '/work',
    sessionId,
    version: '2.1.332',
    timestamp,
  };
  const id = 'toolu-filing';
  return [
    {
      ...common,
      parentUuid: null,
      type: 'user',
      uuid: 'u-typed',
      message: { role: 'user', content: 'file the ticket' },
      origin: { kind: 'human' },
      promptSource: 'typed',
    },
    {
      ...common,
      parentUuid: 'u-typed',
      type: 'assistant',
      uuid: 'u-call',
      requestId: 'req-call',
      message: {
        model: 'claude-opus-5-5',
        id: 'msg-call',
        type: 'message',
        role: 'assistant',
        content: [
          { type: 'tool_use', id, name: 'Bash', input: { command: filing } },
        ],
        stop_reason: 'tool_use',
      },
    },
    {
      ...common,
      parentUuid: 'u-call',
      type: 'user',
      uuid: 'u-result',
      message: {
        role: 'user',
        content: [
          {
            tool_use_id: id,
            type: 'tool_result',
            content: '└  Done.',
            is_error: false,
          },
        ],
      },
      toolUseResult: { stdout: '└  Done.' },
    },
  ]
    .map((entry) => `${JSON.stringify(entry)}\n`)
    .join('');
}

// No dataset publishes the two columns of the views yet, so this one does.
const probe = {
  'card.md': 'The texts for a judge.\n',
  'documents.ts': `
    import { View } from '@eltjs/elt-sqlite';
    import { destination } from '../../destination.ts';
    import corpus from '../duplicates/corpus.ts';
    export default new View({
      into: destination,
      name: 'gold_probe_documents',
      description: 'The tickets.',
      columns: { _id: 'Id.', title: 'Title.', text: 'Text.' },
      sql: \`SELECT _id, title, text FROM "\${corpus.name}"\`,
    });`,
  'groups.ts': `
    import { View } from '@eltjs/elt-sqlite';
    import { destination } from '../../destination.ts';
    import corpus from '../duplicates/corpus.ts';
    export default new View({
      into: destination,
      name: 'gold_probe_groups',
      description: 'One group for all.',
      columns: { query_id: 'The ticket.', group_key: 'The group.' },
      sql: \`SELECT _id AS query_id, 'all' AS group_key FROM "\${corpus.name}"\`,
    });`,
  ...Object.fromEntries(
    ['corpus', 'queries'].map((side) => [
      `${side}.ts`,
      `
    import { View } from '@eltjs/elt-sqlite';
    import { destination } from '../../destination.ts';
    import side from '../duplicates/${side}.ts';
    export default new View({
      into: destination,
      name: 'gold_probe_${side}',
      description: 'The rows of a view as queries.',
      columns: { _id: 'Id.', text: 'Id.', at: 'A date.', reason: 'NULL.', filed: 'Text.', proven: 'Proof.' },
      sql: \`SELECT _id, _id AS text, '2026-12-20T00:00:00Z' AS at, NULL AS reason, filed, proven FROM "\${side.name}"\`,
    });`,
    ]),
  ),
  'probe.ts': `
    import { Corpus, DatasetBuilder, GroupRoles, Split, Subset } from '@capricious/datasets';
    import documents from './documents.ts';
    import corpus from './corpus.ts';
    import groups from './groups.ts';
    import queries from './queries.ts';
    const features = { filed: 'string', proven: 'bool' };
    // The salt puts the one group on test.
    const splits = [new Split({ name: 'test', role: 'test' })];
    export default new DatasetBuilder({
      name: 'probe',
      roles: new GroupRoles({ salt: 'probe', devShare: 0.5, groups }),
      subsets: [
        new Subset({ name: 'corpus', corpus: new Corpus({ view: documents }), queries: corpus, features, splits }),
        new Subset({ name: 'queries', corpus: new Corpus({ view: documents }), queries, features, splits }),
      ],
      repo: 'ezzabuzaid/probe',
    });`,
};

test('the text of a ticket for a judge', async (t) => {
  await using home = await new TemporaryFiles().directory('filed-texts-', {
    files: {
      'releases/agent-backlog-search/.gitkeep': '',
      'releases/agent-backlog-duplicates/.gitkeep': '',
      'releases/agent-backlog-duplicate-judge/.gitkeep': '',
      'releases/probe/.gitkeep': '',
    },
  });
  // A copy and not a link, since the probe is a dataset beside the others.
  await cp(join(import.meta.dirname, '../src'), join(home.path, 'src'), {
    recursive: true,
  });
  await symlink(
    join(import.meta.dirname, '../../../../node_modules'),
    join(home.path, 'node_modules'),
  );
  await mkdir(join(home.path, 'src/gold/probe'));
  for (const [name, text] of Object.entries(probe))
    await writeFile(join(home.path, 'src/gold/probe', name), text);

  const filedAt = Date.parse('2026-12-20T09:05:00Z');
  const transcripts = join(home.path, '.claude/projects/-work');
  await mkdir(transcripts, { recursive: true });
  const session = join(
    transcripts,
    '7f1c2a90-0000-4000-8000-0000000000e1.jsonl',
  );
  await writeFile(session, transcript(new Date(filedAt - 10).toISOString()));
  const modified = new Date(Date.now() - 86_400_000);
  await utimes(session, modified, modified);

  const backlog = join(home.path, '.agent-backlog');
  await mkdir(backlog);
  const oldStore = await new Command(
    'sqlite3',
    ['-bail', join(backlog, 'backlog.sqlite')],
    {
      cwd: home.path,
      env: { HOME: home.path, PATH: process.env['PATH'] },
      clock: globalThis,
    },
  ).run({
    input: `${await readFile(join(import.meta.dirname, 'backlog-schema-9.sql'), 'utf8')}
      INSERT INTO repositories (id, name, git_common_directory)
      VALUES (1, 'agent-backlog', '/work/agent-backlog/.git');
      INSERT INTO backlog_items (id, repository_id, title, description, kind, work_type, created_at_ms, updated_at_ms)
      SELECT value ->> 'id', 1, value ->> 'title', value ->> 'description', 'feature', 'change', ${filedAt}, ${filedAt} + (value ->> 'changed')
      FROM json_each('${JSON.stringify(oldTickets).replaceAll("'", "''")}');`,
  });
  assert.equal(oldStore.exitCode, 0, oldStore.output);
  const recorded = firstEnding + endings.length;
  const store = new BacklogRepository(backlog);
  try {
    const { id } = store.create(
      {
        name: 'agent-backlog',
        gitCommonDirectory: '/work/agent-backlog/.git',
      },
      {
        title: 'Run the import at night',
        description: 'It must not stop.\n\nDone when it runs.',
        kind: 'feature',
        workType: 'change',
      },
    );
    assert.equal(id, recorded);
    store.complete(7);
    store.complete(9, { kind: 'duplicate', itemId: 4 });
    store.complete(13);
    store.complete(id, { kind: 'duplicate', itemId: 1 });
  } finally {
    store.close();
  }

  const build = await new Command('capricious-datasets', ['build', 'probe'], {
    cwd: home.path,
    env: {
      HOME: home.path,
      PATH: process.env.PATH,
      NODE_OPTIONS: '--conditions=@agent-backlog/source',
    },
    clock: globalThis,
  }).run();
  assert.equal(build.exitCode, 0, build.output);

  const published = async (subset: string) => {
    const { queries } = await new MtebLayout({
      subset,
      split: 'test',
      queries: {
        fields: [],
        parse: ({ filed, proven }) => ({ filed, proven }),
        stringify: (query) => query,
      },
    }).readTopics(new DirFileSystem(join(home.path, 'output/probe')));
    return Object.fromEntries(queries);
  };
  const text = (...parts: readonly string[]) =>
    ['Repository: agent-backlog', ...parts].join('\n\n');

  await t.test(
    'a ticket that a search finds has the text it was filed with, or its known opening, or what stands before its first later note',
    async () => {
      assert.deepEqual(await published('corpus'), {
        1: {
          filed: text(
            'Keep the nightly import alive',
            'It stops at night.',
            'Seen 2026-12-01 on the Mac.',
          ),
          proven: true,
        },
        2: {
          filed: text(
            'Hide the token',
            'The log shows it.',
            'Duplicates of it stand in each line, not before 2026-12-01.',
          ),
          proven: false,
        },
        3: {
          filed: text(
            'Move the docs',
            'Two sites hold them.\nOne is old.',
            'Nobody reads it.',
          ),
          proven: false,
        },
        4: { filed: text('Load the login page'), proven: false },
        5: { filed: text('Fill the footer', 'It is empty.'), proven: false },
        6: {
          filed: text('Send the upload again', 'Wait a second.'),
          proven: false,
        },
        7: {
          filed: text('Mask the token', 'It is in the log.'),
          proven: false,
        },
        8: {
          filed: text('Count the reports (seen in two runs', 'One is lost.'),
          proven: false,
        },
        9: { filed: text('No package has it.'), proven: false },
        10: {
          filed: text(
            'Duplicate wake delivery (fixed by #5), seen again',
            'It wakes two times.',
          ),
          proven: false,
        },
        11: {
          filed: text('Remove what was merged in #6', 'It is unused.'),
          proven: false,
        },
        12: {
          filed: text('Stop the wake (duplicate of #10)', 'It wakes again.'),
          proven: true,
        },
        13: { filed: text('Trace each call', 'It is slow.'), proven: false },
        14: { filed: text('Wait for a minute.'), proven: false },
        15: {
          filed: text(
            'Read the log',
            'It was seen on 2026-12-06 and fixed 2026-12-07.\nIt is DONE at last, and a CLOSED door since May, 2026-12-08.\nIt was UNFIXED 2026-12-09, as NOTES 2026-12-10 say in a NOTE before May, 2026-12-11.',
          ),
          proven: false,
        },
        16: {
          filed: text('Read the log again', 'It is not DONE yet.'),
          proven: false,
        },
        ...Object.fromEntries(
          headings.map(([, kept], index) => [
            firstHeading + index,
            { filed: text('Fix the export', kept), proven: false },
          ]),
        ),
        ...Object.fromEntries(
          endings.map((_, index) => [
            firstEnding + index,
            { filed: text('Fix the import', 'It is broken.'), proven: false },
          ]),
        ),
        [recorded]: {
          filed: text(
            'Run the import at night',
            'It must not stop.',
            'Done when it runs.',
          ),
          proven: true,
        },
      });
    },
  );

  await t.test(
    'a ticket that asks has the text it was filed with, or its title alone, also when the same ticket has more as one that a search finds',
    async () => {
      assert.deepEqual(await published('queries'), {
        7: { filed: text('Mask the token'), proven: false },
        9: { filed: text(), proven: false },
        13: { filed: text('Trace each call'), proven: false },
        [recorded]: {
          filed: text(
            'Run the import at night',
            'It must not stop.',
            'Done when it runs.',
          ),
          proven: true,
        },
      });
    },
  );
});
