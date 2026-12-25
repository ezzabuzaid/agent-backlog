import assert from 'node:assert/strict';
import { mkdir, readFile, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { HfDatasetLayout } from '@zukhruf/evals/ranking';
import { DirFileSystem, TemporaryFiles } from '@zukhruf/fs';
import { Command } from '@zukhruf/process';

import { BacklogRepository } from '@agent-backlog/backlog-store';

// Copied from transcript() of refresh.test.ts; this copy takes the session
// and gives the calls their ids. #9556 extracts every copy.
function transcript(
  session: string,
  timestamp: string,
  commands: readonly string[],
): string {
  const common = {
    isSidechain: false,
    userType: 'external',
    entrypoint: 'cli',
    cwd: '/work',
    sessionId: session,
    version: '2.1.332',
    timestamp,
  };
  const entries: Record<string, unknown>[] = [
    {
      ...common,
      parentUuid: null,
      type: 'user',
      uuid: `u-typed-${session}`,
      message: { role: 'user', content: 'file the tickets' },
      origin: { kind: 'human' },
      promptSource: 'typed',
    },
  ];
  for (const [index, command] of commands.entries()) {
    const id = `toolu-${session}-${index}`;
    entries.push(
      {
        ...common,
        parentUuid: entries.at(-1)?.uuid,
        type: 'assistant',
        uuid: `u-${id}`,
        requestId: `req-${id}`,
        message: {
          model: 'claude-opus-5-5',
          id: `msg-${id}`,
          type: 'message',
          role: 'assistant',
          content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }],
          stop_reason: 'tool_use',
        },
      },
      {
        ...common,
        parentUuid: `u-${id}`,
        type: 'user',
        uuid: `u-result-${id}`,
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
        toolUseResult: { stdout: '└  Done.', stderr: '', interrupted: false },
      },
    );
  }
  return `${entries.map((entry) => JSON.stringify(entry)).join('\n')}\n`;
}

const first = (folder: string) =>
  `read the ${folder} folder before the first write of a run`;
const second = (folder: string) =>
  `print one line for every table that the ${folder} copy changed`;
const work = (folder: string) =>
  `Fix: (1) ${first(folder)}; (2) ${second(folder)}; (3) close the file.`;

// Each ticket by its id, with the text that it was filed with. These were filed
// before the backlog kept that text.
const oldTickets = {
  1: { title: 'Keep the nightly import alive', description: work('invoice') },
  2: { title: 'Stop the token from leaking', description: work('badge') },
  3: { title: 'Move the docs to one site', description: work('manual') },
  4: {
    title: 'Make the login page load',
    description: `${work('avatar')}\nThen the old folder goes.`,
  },
  5: { title: 'Drop the second index', description: work('ledger') },
  6: {
    title: 'Show the version in the footer',
    description: work('banner').replace('Fix:', 'Seen in:'),
  },
  7: {
    title: 'Read the release folder before each write',
    description: work('release'),
  },
  8: {
    title: 'Cache the thumbnail images',
    description: work('photo').replace(
      second('photo'),
      first('photo').replace('first', 'last'),
    ),
  },
  9: {
    title: 'Rotate the signing keys',
    description: `Steps:\n1. ${first('cookie')}\n2. ${second('cookie')}\n3. close the file.`,
  },
  10: { title: 'Retry a failed upload', description: work('parcel') },
  11: { title: 'Upload again when it fails', description: work('envelope') },
  12: { title: 'Sort the results', description: 'By score.' },
  13: { title: 'Lock the release', description: 'By hand.' },
  14: { title: 'Freeze the release', description: 'Duplicate of #13' },
  15: { title: 'Order the results', description: 'Duplicate of #12' },
  16: {
    title: 'Try an upload twice',
    description: 'Wait a second.\nThen send it again.',
  },
};

const newTickets = {
  17: { title: 'Close the release', description: 'Folded into #13' },
  18: {
    title: 'Name each queue',
    description: `The queue has no name. To do:\n1) ${first('sensor')}\n2) ${second('sensor')}\n3) close the file.`,
  },
  19: { title: 'Pin the base image', description: work('poster') },
  20: {
    title: 'Hide the empty column',
    description: work('voucher').replace(second('voucher'), second('badge')),
  },
  21: {
    title: 'Split the settings page',
    description: work('coupon').replace('Fix:', 'Out of scope:'),
  },
  22: {
    title: 'Restore the nightly job',
    description: work('invoice').toUpperCase(),
  },
  23: {
    title: 'Group the alerts',
    description: `Fix: (1) ${first('catalog')}; (2) close it; (3) ${second('catalog')}.`,
  },
  24: {
    title: 'Label the axes',
    description: work('printer').replace('Fix:', 'Fix'),
  },
  25: {
    title: 'Replace the parser',
    description: work('sticker').replace('Fix:', 'This was the old plan:'),
  },
  26: {
    title: 'Trim the menu',
    description: work('receipt').replace('Fix:', 'The menu must not do:'),
  },
  // Four that a reader found doubtful, by their ids in card.md.
  3907: { title: 'Sweep the attic', description: work('lamp') },
  4509: { title: 'Sweep the cellar', description: work('wine') },
  8256: { title: 'Sweep the garage', description: work('tyre') },
  8292: { title: 'Sweep the kitchen', description: work('plate') },
  // The last ticket that the draw covers, and the first after it.
  10415: { title: 'Widen the sidebar', description: work('compass') },
  10416: { title: 'Widen the margin', description: work('lantern') },
  10417: { title: 'Save the draft', description: 'Save it on each key.' },
  10418: { title: 'Keep the draft', description: 'Keep it on each key.' },
};

const tickets = { ...oldTickets, ...newTickets };

// Tickets 27 to 96 are 28 on dev and 42 on test, so each side has more than 20.
const titleTicket = (index: number) => ({
  title: `Print the rows of table ${index} after each copy`,
  description: `The rows of table ${index} are not printed after a copy. The run ends, and the one line that stays is the path of the file, so nobody sees which table grew and which one shrank. Print them below the path, one line for each table that the copy wrote to.`,
});
// The last one is a copy of the first.
const titleTickets = [
  ...Array.from({ length: 70 }, (_, index) => titleTicket(index)),
  { ...titleTicket(0), title: titleTicket(0).title.toUpperCase() },
];

const wholeTicket = (id: keyof typeof tickets, repository: string) =>
  `Repository: ${repository}\n\n${tickets[id].title}\n\n${tickets[id].description}`;

test('the published pairs for the check of a judge', async (t) => {
  await using home = await new TemporaryFiles().directory('duplicate-judge-', {
    files: {
      'releases/agent-backlog-search/.gitkeep': '',
      'releases/agent-backlog-duplicates/.gitkeep': '',
      'releases/agent-backlog-duplicate-judge/.gitkeep': '',
      'src/gold/search/card.md': '# The searches\n',
      'src/gold/duplicates/card.md': '# The duplicates\n',
      'src/gold/duplicate-judge/card.md': '# The pairs\n',
    },
  });
  const transcripts = join(home.path, '.claude/projects/-work');
  await mkdir(transcripts, { recursive: true });
  const modified = new Date(Date.now() - 86_400_000);
  const writeSession = async (
    session: string,
    at: number,
    commands: readonly string[],
  ) => {
    const file = join(transcripts, `${session}.jsonl`);
    await writeFile(
      file,
      transcript(session, new Date(at).toISOString(), commands),
    );
    await utimes(file, modified, modified);
  };
  const backlog = join(home.path, '.agent-backlog');
  await mkdir(backlog);
  // No operation of today's store files a ticket without a record of its text,
  // so the old tickets come in a store of schema 9, which the product migrates.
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
      SELECT key, 1, value ->> 'title', value ->> 'description', 'feature', 'change', filed.at_ms, filed.at_ms
      FROM json_each('${JSON.stringify(oldTickets).replaceAll("'", "''")}')
      JOIN (SELECT unixepoch('2026-12-20T09:05:00Z') * 1000 AS at_ms) AS filed;`,
  });
  assert.equal(oldStore.exitCode, 0, oldStore.output);
  const store = new BacklogRepository(backlog);
  const filedAt = new Map<string, string>();
  const agentBacklog = {
    name: 'agent-backlog',
    gitCommonDirectory: '/work/agent-backlog/.git',
  };
  const zukhruf = {
    name: 'zukhruf',
    gitCommonDirectory: '/work/zukhruf/.git',
  };
  const asked = { kind: 'feature', workType: 'change' } as const;
  try {
    // The store counts the ids up, also over a removed ticket, so a ticket gets
    // its id after a filler for each id that is free below it.
    store.write(() => {
      let filed = Object.keys(oldTickets).length;
      for (const [id, ticket] of Object.entries(newTickets)) {
        while (filed < Number(id) - 1) {
          filed = store.create(agentBacklog, { title: 'Filler', ...asked }).id;
          store.remove(filed);
        }
        filed = store.create(agentBacklog, { ...ticket, ...asked }).id;
        // Between the other tickets and their changes: the store dates both in
        // milliseconds, and a change with the date of the filing reads as none.
        if (filed === 26)
          for (const title of titleTickets)
            filed = store.create(zukhruf, { ...title, ...asked }).id;
      }
    });
    store.update(2, { description: `${work('badge')}\nDone: no leak.` });
    store.update(3, { repositoryId: store.get(27).repositoryId });
    store.update(4, { description: `${work('avatar')}\nDone in the release.` });
    store.update(5, { description: `${work('ledger')}\nDone in the release.` });
    store.update(11, { description: `${work('envelope')}\nDuplicate of #10` });
    store.update(12, { description: 'By score, then by age.' });
    store.update(16, { description: 'Wait a second.\nDuplicate of #10' });
    store.update(18, {
      description: `${tickets[18].description}\nDone: each has one.`,
    });
    store.update(10417, {
      title: 'Save the form',
      description: 'Done: it saves.',
      repositoryId: store.get(27).repositoryId,
    });
    // To close a ticket is a change of it, so an old one that has a note needs its
    // filing command below: it no longer reads as never changed.
    for (const id of [11, 14, 15, 16, 17]) store.complete(id);
    store.complete(10418, { kind: 'duplicate', itemId: 10417 });
    for (const { id, createdAtMs } of store.list())
      filedAt.set(String(id), new Date(createdAtMs).toISOString());
    await writeSession(
      '7f1c2a90-0000-4000-8000-0000000000d5',
      store.get(1).createdAtMs - 10,
      ([2, 3, 4, 11, 14, 15, 16] as const).map(
        (id) =>
          `agent-backlog items create --title "${tickets[id].title}" --description "${tickets[id].description}"`,
      ),
    );
    // Neither command filed ticket 5: one ran half an hour before it was filed,
    // the other just after.
    const { title, description, createdAtMs } = store.get(5);
    await writeSession(
      '7f1c2a90-0000-4000-8000-0000000000d6',
      createdAtMs - 1_800_000,
      [
        `agent-backlog items create --title "${title}" --description "${tickets[5].description}"`,
      ],
    );
    await writeSession(
      '7f1c2a90-0000-4000-8000-0000000000d7',
      createdAtMs + 10,
      [
        `agent-backlog items update 5 --title "${title}" --description "${description}"`,
      ],
    );
    // The draft refuses a dataset with no query, and this is one of the searches.
    await writeSession(
      '7f1c2a90-0000-4000-8000-0000000000d8',
      createdAtMs + 20,
      ['agent-backlog items list -q "release lock"'],
    );
  } finally {
    store.close();
  }
  const run = (script: string) =>
    new Command(
      process.execPath,
      [
        '--conditions=@agent-backlog/source',
        join(import.meta.dirname, '../src', script),
      ],
      { cwd: home.path, env: { HOME: home.path }, clock: globalThis },
    ).run();
  const refresh = await run('refresh.ts');
  assert.equal(refresh.exitCode, 0, refresh.output);
  const draft = await run('draft.ts');
  assert.equal(draft.exitCode, 0, draft.output);
  assert.deepEqual(
    Array.from(
      draft.stdout.matchAll(
        /^agent-backlog-duplicate-judge (\S+ \S+): [1-9]\d* queries$/gm,
      ),
      ([, side]) => side,
    ),
    ['built dev', 'built test', 'recorded dev', 'recorded test'],
  );

  const read = (dataset: string, subset: string, split: string) =>
    new HfDatasetLayout({
      subset,
      split,
      queries: {
        fields: [],
        parse: ({ text, at, group }) => ({ text, at, group }),
        stringify: (query) => query,
      },
    }).read(new DirFileSystem(join(home.path, 'output', dataset)));
  const sides = await Promise.all(
    ['built', 'recorded'].flatMap((subset) =>
      ['dev', 'test'].map(async (split) => {
        const { corpus, queries, qrels } = await read(
          'agent-backlog-duplicate-judge',
          subset,
          split,
        );
        const documents = new Map(await Array.fromAsync(corpus));
        return [...queries].map(([id, query]) => ({
          ...query,
          id,
          subset,
          split,
          answers: [...qrels.case(id).expected].map(([document, grade]) => ({
            text: documents.get(document)?.text,
            grade,
          })),
        }));
      }),
    ),
  );
  const pairs = sides.flat();
  const built = pairs.filter(({ subset }) => subset === 'built');
  const recorded = pairs.filter(({ subset }) => subset === 'recorded');

  await t.test(
    'a ticket with two steps gives three pairs: a step asks for the whole ticket with grade 1, and the whole ticket and a step each ask for another step with grade 0',
    () => {
      const heading = 'Repository: agent-backlog\n\n';
      assert.deepEqual(
        built
          .filter(({ group }) => group === '1')
          .map(({ id, text, answers }) => ({ id, text, answers })),
        [
          {
            id: '1-step-in-whole',
            text: `${heading}${first('invoice')}`,
            answers: [{ text: wholeTicket(1, 'agent-backlog'), grade: 1 }],
          },
          {
            id: '1-two-steps',
            text: `${heading}${first('invoice')}`,
            answers: [{ text: `${heading}${second('invoice')}`, grade: 0 }],
          },
          {
            id: '1-whole-in-step',
            text: wholeTicket(1, 'agent-backlog'),
            answers: [{ text: `${heading}${second('invoice')}`, grade: 0 }],
          },
        ],
      );
    },
  );

  await t.test(
    'only a ticket whose whole filed text is recorded or proven, that is in no known pair and that lists two unlike steps of work, gives pairs with a step, and it is read as it was filed, in the repository of today when nothing recorded its filing',
    () => {
      assert.deepEqual(
        Object.fromEntries(
          built
            .filter(({ id }) => id.endsWith('-whole-in-step'))
            .map(({ group, text }) => [group, text]),
        ),
        {
          1: wholeTicket(1, 'agent-backlog'),
          2: wholeTicket(2, 'agent-backlog'),
          3: wholeTicket(3, 'zukhruf'),
          9: wholeTicket(9, 'agent-backlog'),
          18: wholeTicket(18, 'agent-backlog'),
          10415: wholeTicket(10415, 'agent-backlog'),
        },
      );
    },
  );

  await t.test(
    'a ticket gives pairs on one side as often as on the other, and none when it was filed after the draw was read, or when a step of it is that of an older ticket on either side',
    () => {
      assert.deepEqual(
        built
          .filter(({ id }) => id.endsWith('-two-steps'))
          .map(({ id, split }) => `${split} ${id}`)
          .toSorted(),
        [
          'dev 2-two-steps',
          'dev 3-two-steps',
          'dev 9-two-steps',
          'test 1-two-steps',
          'test 10415-two-steps',
          'test 18-two-steps',
        ],
      );
    },
  );

  await t.test(
    'on each side the 20 titles that a hash of the id puts first ask for the text of their own ticket with grade 1',
    () => {
      const drawn = (split: string, tables: readonly number[]) =>
        tables.map((table) => ({
          split,
          text: `Repository: zukhruf\n\n${titleTicket(table).title}`,
          answers: [
            {
              text: `Repository: zukhruf\n\n${titleTicket(table).description}`,
              grade: 1,
            },
          ],
        }));
      assert.deepEqual(
        built
          .filter(({ id }) => id.endsWith('-title-own-text'))
          .toSorted((one, other) => Number(one.group) - Number(other.group))
          .toSorted((one, other) => one.split.localeCompare(other.split))
          .map(({ split, text, answers }) => ({ split, text, answers })),
        [
          ...drawn(
            'dev',
            [
              0, 1, 6, 7, 8, 11, 23, 24, 25, 32, 38, 44, 53, 54, 55, 58, 64, 65,
              66, 67,
            ],
          ),
          ...drawn(
            'test',
            [
              2, 4, 13, 17, 26, 31, 33, 37, 39, 40, 45, 47, 49, 51, 56, 60, 61,
              62, 63, 69,
            ],
          ),
        ],
      );
    },
  );

  await t.test(
    'the lock counts each pair that is left out by its reason',
    async () => {
      const lock: unknown = JSON.parse(
        await readFile(
          join(
            home.path,
            'output/agent-backlog-duplicate-judge/release.lock.json',
          ),
          'utf8',
        ),
      );
      assert.partialDeepStrictEqual(lock, {
        funnel: {
          // Three pairs for each of the four doubtful tickets, for 20 and 22,
          // which copy a step, and for 19, since dev has one ticket more. Then
          // the copied title, and the 30 titles after the 20 of each side.
          gold_duplicate_judge_built_queries: {
            label_doubtful: 12,
            near_copy: 7,
            not_drawn: 33,
          },
          gold_duplicate_judge_recorded_queries: { text_not_proven: 2 },
        },
      });
    },
  );

  await t.test(
    'a recorded pair is a pair of the same work, by a note or by a record, whose two tickets have a recorded or a proven text, with grade 1, and each is read as it was filed, without what was changed later: the note, the title, the text or, when the filing is recorded, the repository',
    () => {
      assert.deepEqual(
        recorded.map(({ id, text, answers }) => ({ id, text, answers })),
        [
          {
            id: '10418-10417',
            text: wholeTicket(10418, 'agent-backlog'),
            answers: [{ text: wholeTicket(10417, 'agent-backlog'), grade: 1 }],
          },
          {
            id: '14-13',
            text: wholeTicket(14, 'agent-backlog'),
            answers: [{ text: wholeTicket(13, 'agent-backlog'), grade: 1 }],
          },
          {
            id: '11-10',
            text: wholeTicket(11, 'agent-backlog'),
            answers: [{ text: wholeTicket(10, 'agent-backlog'), grade: 1 }],
          },
        ],
      );
    },
  );

  await t.test(
    'a recorded pair is on the side of its ticket in the duplicates',
    async () => {
      const splitOf = new Map(
        (
          await Promise.all(
            ['dev', 'test'].map(async (split) =>
              [
                ...(await read('agent-backlog-duplicates', 'duplicate', split))
                  .queries,
              ].map(([id]) => [id, split] as const),
            ),
          )
        ).flat(),
      );
      assert.deepEqual(
        recorded.map(({ id, split }) => [id, split]),
        [
          ['10418-10417', splitOf.get('10418')],
          ['14-13', splitOf.get('14')],
          ['11-10', splitOf.get('11')],
        ],
      );
    },
  );

  await t.test('the pairs of one ticket are on one side', () => {
    assert.deepEqual(
      [...Map.groupBy(built, ({ id }) => id.split('-')[0])].filter(
        ([, ofTicket]) => new Set(ofTicket.map(({ split }) => split)).size > 1,
      ),
      [],
    );
  });

  await t.test('a pair is dated by when the ticket that asks was filed', () => {
    assert.deepEqual(
      pairs.map(({ id, at }) => ({ id, at })),
      pairs.map(({ id }) => ({ id, at: filedAt.get(id.split('-')[0] ?? '') })),
    );
  });
});
