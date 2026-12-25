import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { open } from '@zukhruf/sqlite-open';

import {
  commandHelpResult,
  errorResult,
  helpResult,
  itemResult,
  itemsResult,
} from '../testing/cli-results.ts';
import { TestedCli } from '../testing/tested-cli.ts';

const CLI = new TestedCli(import.meta.url);

const NO_PAGE = { next: null };

test('items update with an option of another command fails with unknown_option and changes nothing', async (t) => {
  await using home = await CLI.home(t.signal);
  const alpha = await home.gitRepository('alpha');
  const { id } = await home.filedItem(alpha, 'keeps its fields');
  const inspect = ['items', 'inspect', String(id), '--json'];
  const before = await home.agentBacklog(alpha, inspect);

  const withNote = await home.agentBacklog(alpha, [
    'items',
    'update',
    String(id),
    '--note',
    'x',
    '--json',
  ]);
  const withStatus = await home.agentBacklog(alpha, [
    'items',
    'update',
    String(id),
    '--status',
    'done',
    '--json',
  ]);

  assert.deepEqual(
    [withNote, withStatus].map((run) => run.refusal()),
    ['--note', '--status'].map((option) => ({
      status: 2,
      stdout: '',
      stderr: {
        status: 'error',
        reason: 'unknown_option',
        message: `unknown option '${option}'`,
        data: { option },
        next: [
          {
            command: 'agent-backlog items update --help',
            argv: ['items', 'update', '--help'],
          },
        ],
      },
    })),
  );
  assert.deepEqual(
    (await home.agentBacklog(alpha, inspect)).json(),
    before.json(),
  );
});

test('items create without a title under --json fails with missing_value, names every missing input and files nothing', async (t) => {
  await using home = await CLI.home(t.signal);
  const alpha = await home.gitRepository('alpha');

  const created = await home.agentBacklog(alpha, [
    'items',
    'create',
    '--kind',
    'debt',
    '--json',
  ]);

  assert.deepEqual(created.refusal(), {
    status: 2,
    stdout: '',
    stderr: {
      status: 'action_required',
      reason: 'missing_value',
      message: 'Missing --title <TEXT>, --work-type <TYPE>.',
      data: { inputs: ['--title <TEXT>', '--work-type <TYPE>'] },
      next: [
        {
          command:
            'agent-backlog items create --kind debt --json --title <TEXT> --work-type <TYPE>',
          argv: [
            'items',
            'create',
            '--kind',
            'debt',
            '--json',
            '--title',
            '<TEXT>',
            '--work-type',
            '<TYPE>',
          ],
        },
      ],
    },
  });
  const items = await home.agentBacklog(alpha, [
    'items',
    'list',
    '--all',
    '--json',
  ]);
  assert.deepEqual(items.json(), {
    items: [],
    pagination: NO_PAGE,
  });
});

test('items delete under --json without --yes fails with confirmation_required and keeps the item', async (t) => {
  await using home = await CLI.home(t.signal);
  const alpha = await home.gitRepository('alpha');
  const { id } = await home.filedItem(alpha, 'still here');

  const deleted = await home.agentBacklog(alpha, [
    'items',
    'delete',
    String(id),
    '--json',
  ]);

  const effect = `Deletes item #${id} "still here" and its conditions; this cannot be undone.`;
  assert.deepEqual(deleted.refusal(), {
    status: 2,
    stdout: '',
    stderr: {
      status: 'action_required',
      reason: 'confirmation_required',
      message: `Delete item ${id} "still here"? This cannot be undone. Rerun with --yes to confirm.`,
      data: { effects: [effect] },
      next: [
        {
          command: `agent-backlog items delete ${id} --json --yes`,
          argv: ['items', 'delete', String(id), '--json', '--yes'],
          when: `Only after a human approves: ${effect}`,
        },
      ],
      userActionRequired: true,
    },
  });
  const inspected = await home.agentBacklog(alpha, [
    'items',
    'inspect',
    String(id),
    '--json',
  ]);
  assert.equal(inspected.status, 0, inspected.stderr);
});

test('items delete --dry-run plans the deletion and changes nothing; --yes deletes it and points at items list', async (t) => {
  await using home = await CLI.home(t.signal);
  const alpha = await home.gitRepository('alpha');
  const { id } = await home.filedItem(alpha, 'filed by mistake');

  const planned = await home.agentBacklog(alpha, [
    'items',
    'delete',
    String(id),
    '--dry-run',
    '--json',
  ]);
  const kept = await home.agentBacklog(alpha, ['items', 'list', '--json']);
  const deleted = await home.agentBacklog(alpha, [
    'items',
    'delete',
    String(id),
    '--yes',
    '--json',
  ]);
  const gone = await home.agentBacklog(alpha, ['items', 'list', '--json']);

  const plan = itemResult.parse(planned.json());
  assert.deepEqual(
    {
      status: planned.status,
      id: plan.item.id,
      outcome: plan.outcome,
      effects: plan.effects,
    },
    {
      status: 0,
      id,
      outcome: 'planned',
      effects: [
        `Deletes item #${id} "filed by mistake" and its conditions; this cannot be undone.`,
      ],
    },
  );
  assert.deepEqual(
    itemsResult.parse(kept.json()).items.map((item) => item.id),
    [id],
  );
  const { outcome, next } = itemResult.parse(deleted.json());
  assert.deepEqual(
    { status: deleted.status, outcome, next },
    {
      status: 0,
      outcome: 'deleted',
      next: [{ command: 'agent-backlog items list', argv: ['items', 'list'] }],
    },
  );
  assert.deepEqual(gone.json(), { items: [], pagination: NO_PAGE });
});

test('items delete of an item that another item waits on fails with item_has_dependents and names the condition to remove', async (t) => {
  await using home = await CLI.home(t.signal);
  const alpha = await home.gitRepository('alpha');
  const first = await home.filedItem(alpha, 'waited on');
  const second = await home.filedItem(alpha, 'waits', [
    '--blocked-by',
    String(first.id),
  ]);
  const [condition] = second.conditions;
  assert.ok(condition);

  const deleted = await home.agentBacklog(alpha, [
    'items',
    'delete',
    String(first.id),
    '--yes',
    '--json',
  ]);

  assert.deepEqual(deleted.refusal(), {
    status: 1,
    stdout: '',
    stderr: {
      status: 'error',
      reason: 'item_has_dependents',
      message: `#${first.id} is a blocked-by condition of #${second.id} (condition ${condition.id}); complete it with agent-backlog items complete ${first.id} instead of deleting it.`,
      data: { conditions: [{ id: condition.id, itemId: second.id }] },
      next: [
        {
          command: `agent-backlog conditions remove ${condition.id}`,
          argv: ['conditions', 'remove', String(condition.id)],
        },
      ],
    },
  });
  const inspected = await home.agentBacklog(alpha, [
    'items',
    'inspect',
    String(first.id),
    '--json',
  ]);
  assert.equal(inspected.status, 0, inspected.stderr);
});

test('a write that waits too long for the write lock of another process fails with backlog_busy and says to run it again', async (t) => {
  await using home = await CLI.home(t.signal);
  const alpha = await home.gitRepository('alpha');
  const { id } = await home.filedItem(alpha, 'contended');
  using holder = open(join(home.path, '.agent-backlog', 'backlog.sqlite'));
  holder.exec('BEGIN IMMEDIATE');

  const completed = await home.agentBacklog(alpha, [
    'items',
    'complete',
    String(id),
    '--json',
  ]);

  assert.deepEqual(completed.refusal(), {
    status: 1,
    stdout: '',
    stderr: {
      status: 'error',
      reason: 'backlog_busy',
      message:
        'Another process is writing to the backlog and did not finish in time. Run the command again.',
      data: {},
      next: [],
    },
  });
});

test('an unknown command fails with unknown_command and exit 2', async (t) => {
  await using home = await CLI.home(t.signal);
  const alpha = await home.gitRepository('alpha');

  const atRoot = await home.agentBacklog(alpha, ['bogus', '--json']);
  const inGroup = await home.agentBacklog(alpha, ['items', 'bogus', '--json']);

  assert.deepEqual(atRoot.refusal(), {
    status: 2,
    stdout: '',
    stderr: {
      status: 'error',
      reason: 'unknown_command',
      message: 'Unknown command "bogus".',
      data: { segment: 'bogus' },
      next: [{ command: 'agent-backlog --help', argv: ['--help'] }],
    },
  });
  assert.deepEqual(inGroup.refusal(), {
    status: 2,
    stdout: '',
    stderr: {
      status: 'error',
      reason: 'unknown_command',
      message: 'Unknown command "bogus".',
      data: { segment: 'bogus' },
      next: [
        { command: 'agent-backlog items --help', argv: ['items', '--help'] },
      ],
    },
  });
});

test('a command of the old grammar fails with unknown_command, runs nothing, and names the command that replaced it', async (t) => {
  await using home = await CLI.home(t.signal);
  const alpha = await home.gitRepository('alpha');
  const { id } = await home.filedItem(alpha, 'stays open');

  const done = await home.agentBacklog(alpha, ['done', String(id), '--json']);
  const moved = await home.agentBacklog(alpha, [
    'repos',
    'move',
    'alpha',
    alpha,
    '--json',
  ]);

  assert.deepEqual(done.refusal(), {
    status: 2,
    stdout: '',
    stderr: {
      status: 'error',
      reason: 'unknown_command',
      message:
        'Unknown command "done". It is now "agent-backlog items complete".',
      data: { segment: 'done', suggestion: 'items complete' },
      next: [
        {
          command: 'agent-backlog items complete --help',
          argv: ['items', 'complete', '--help'],
        },
      ],
    },
  });
  assert.deepEqual(moved.refusal(), {
    status: 2,
    stdout: '',
    stderr: {
      status: 'error',
      reason: 'unknown_command',
      message:
        'Unknown command "repos move". It is now "agent-backlog repos relink".',
      data: { segment: 'move', suggestion: 'repos relink' },
      next: [
        {
          command: 'agent-backlog repos relink --help',
          argv: ['repos', 'relink', '--help'],
        },
      ],
    },
  });
  const inspected = await home.agentBacklog(alpha, [
    'items',
    'inspect',
    String(id),
    '--json',
  ]);
  assert.equal(itemResult.parse(inspected.json()).item.status, 'open');
});

test('help --json lists every command with its operands, options, consent and result', async (t) => {
  await using home = await CLI.home(t.signal);

  const all = await home.agentBacklog(home.path, ['help', '--json']);
  const one = await home.agentBacklog(home.path, [
    'conditions',
    'remove',
    '--help',
    '--json',
  ]);

  assert.equal(all.status, 0, all.stderr);
  assert.deepEqual(
    helpResult.parse(all.json()).commands.map((command) => command.path),
    [
      'items list',
      'items inspect',
      'items create',
      'items update',
      'items complete',
      'items reopen',
      'items delete',
      'items stats',
      'conditions list',
      'conditions add',
      'conditions remove',
      'conditions resolve',
      'repos list',
      'repos relink',
      'ready',
      'doctor',
      'explore',
      'serve',
    ],
  );
  const help = commandHelpResult.parse(one.json());
  assert.deepEqual(
    {
      status: one.status,
      path: help.path,
      operands: help.operands,
      consent: help.consent,
      context: help.context,
      options: help.options.map((option) => option.flags),
    },
    {
      status: 0,
      path: 'conditions remove',
      operands: [
        { name: 'condition', required: true, description: 'Condition ID' },
      ],
      consent: 'destructive',
      context: 'condition',
      options: [
        '--dry-run',
        '-y, --yes',
        '-v, --version',
        '--json',
        '--non-interactive',
        '--no-color',
      ],
    },
  );
});

test('reads in a Git checkout that no write registered list nothing and register nothing', async (t) => {
  await using home = await CLI.home(t.signal);
  const alpha = await home.gitRepository('alpha');
  const createNext = {
    command:
      'agent-backlog items create --title <TEXT> --kind <KIND> --work-type <TYPE>',
    argv: [
      'items',
      'create',
      '--title',
      '<TEXT>',
      '--kind',
      '<KIND>',
      '--work-type',
      '<TYPE>',
    ],
  };

  const items = await home.agentBacklog(alpha, ['items', '--json']);
  const ready = await home.agentBacklog(alpha, ['ready', '--json']);
  const conditions = await home.agentBacklog(alpha, ['conditions', '--json']);
  const stats = await home.agentBacklog(alpha, ['items', 'stats', '--json']);
  const repositories = await home.agentBacklog(alpha, ['repos', '--json']);

  assert.deepEqual(
    [items, ready, conditions].map((run) => ({
      status: run.status,
      result: run.json(),
    })),
    [
      {
        status: 0,
        result: { items: [], pagination: NO_PAGE, next: [createNext] },
      },
      {
        status: 0,
        result: { items: [], pagination: NO_PAGE, next: [createNext] },
      },
      {
        status: 0,
        result: { conditions: [], pagination: NO_PAGE, next: [createNext] },
      },
    ],
  );
  assert.equal(stats.status, 0, stats.stderr);
  assert.partialDeepStrictEqual(stats.json(), {
    stats: { openTotal: 0 },
  });
  assert.deepEqual(repositories.json(), {
    repositories: [],
    pagination: NO_PAGE,
  });
});

test('a read outside a Git checkout without --repository fails with missing_repository', async (t) => {
  await using home = await CLI.home(t.signal);
  const plain = join(home.path, 'plain');
  await mkdir(plain);

  const listed = await home.agentBacklog(plain, ['items', 'list', '--json']);

  const { status, reason, next } = errorResult.parse(listed.refusal().stderr);
  assert.deepEqual(
    { exit: listed.status, stdout: listed.stdout, status, reason, next },
    {
      exit: 2,
      stdout: '',
      status: 'action_required',
      reason: 'missing_repository',
      next: [
        {
          command: 'agent-backlog items list --json --repository <REPOSITORY>',
          argv: ['items', 'list', '--json', '--repository', '<REPOSITORY>'],
        },
        { command: 'agent-backlog repos list', argv: ['repos', 'list'] },
      ],
    },
  );
});

test('an option of a command before the command name fails with unknown_option, while --json there runs the command', async (t) => {
  await using home = await CLI.home(t.signal);
  const alpha = await home.gitRepository('alpha');
  const { id } = await home.filedItem(alpha, 'listed');

  const before = await home.agentBacklog(alpha, [
    '--repository',
    'alpha',
    'items',
    'list',
    '--json',
  ]);
  const global = await home.agentBacklog(alpha, ['--json', 'items', 'list']);

  assert.deepEqual(before.refusal(), {
    status: 2,
    stdout: '',
    stderr: {
      status: 'error',
      reason: 'unknown_option',
      message: "unknown option '--repository'",
      data: { option: '--repository' },
      next: [{ command: 'agent-backlog --help', argv: ['--help'] }],
    },
  });
  assert.deepEqual(
    {
      status: global.status,
      ids: itemsResult.parse(global.json()).items.map((item) => item.id),
    },
    { status: 0, ids: [id] },
  );
});

test('an option without its value fails with missing_value, names the option and files nothing', async (t) => {
  await using home = await CLI.home(t.signal);
  const alpha = await home.gitRepository('alpha');

  const created = await home.agentBacklog(alpha, [
    'items',
    'create',
    '--title',
    'x',
    '--kind',
    '--json',
  ]);

  assert.deepEqual(created.refusal(), {
    status: 2,
    stdout: '',
    stderr: {
      status: 'action_required',
      reason: 'missing_value',
      message: "option '--kind <KIND>' argument missing",
      data: { inputs: ['--kind <KIND>'] },
      next: [
        {
          command: 'agent-backlog items create --title x --json --kind <KIND>',
          argv: [
            'items',
            'create',
            '--title',
            'x',
            '--json',
            '--kind',
            '<KIND>',
          ],
        },
        {
          command: 'agent-backlog items create --help',
          argv: ['items', 'create', '--help'],
        },
      ],
    },
  });
  const items = await home.agentBacklog(alpha, [
    'items',
    'list',
    '--all',
    '--json',
  ]);
  assert.deepEqual(items.json(), {
    items: [],
    pagination: NO_PAGE,
  });
});

test('items complete into itself, a missing item, two items, no item or an item that ended in it fails with its reason, and changes nothing', async (t) => {
  await using home = await CLI.home(t.signal);
  const alpha = await home.gitRepository('alpha');
  const stays = String((await home.filedItem(alpha, 'the original')).id);
  const ended = String((await home.filedItem(alpha, 'filed twice')).id);
  const complete = (...args: string[]) =>
    home.agentBacklog(alpha, ['items', 'complete', ...args]);
  await complete(ended, '--duplicate-of', stays);
  const list = ['items', 'list', '--all', '--json'];
  const before = (await home.agentBacklog(alpha, list)).json();
  const step = (...argv: string[]) => ({
    command: `agent-backlog ${argv.join(' ')}`,
    argv,
  });
  const help = step('items', 'complete', '--help');

  const runs = [
    await complete(stays, '--duplicate-of', stays, '--json'),
    await complete(ended, '--merged-into', ended, '--json'),
    await complete(stays, '--duplicate-of', '99999', '--json'),
    await complete(
      stays,
      '--duplicate-of',
      ended,
      '--merged-into',
      '7',
      '--json',
    ),
    await complete(stays, '--merged-into', '0', '--json'),
    await complete(stays, '--json', '--merged-into'),
    await complete(stays, '--merged-into', ended, '--json'),
  ];

  assert.deepEqual(
    runs.map((run) => run.refusal()),
    [
      {
        status: 2,
        stdout: '',
        stderr: {
          status: 'error',
          reason: 'invalid_arguments',
          message: `#${stays} cannot be completed into itself.`,
          data: { fields: ['--duplicate-of'] },
          next: [step('items', 'inspect', stays)],
        },
      },
      {
        status: 2,
        stdout: '',
        stderr: {
          status: 'error',
          reason: 'invalid_arguments',
          message: `#${ended} cannot be completed into itself.`,
          data: { fields: ['--merged-into'] },
          next: [step('items', 'inspect', ended)],
        },
      },
      {
        status: 1,
        stdout: '',
        stderr: {
          status: 'error',
          reason: 'item_not_found',
          message: 'Backlog item #99999 was not found.',
          data: {},
          next: [step('items', 'list')],
        },
      },
      {
        status: 2,
        stdout: '',
        stderr: {
          status: 'error',
          reason: 'invalid_arguments',
          message: 'Give --duplicate-of or --merged-into, not both.',
          data: { fields: ['--duplicate-of', '--merged-into'] },
          next: [help],
        },
      },
      {
        status: 2,
        stdout: '',
        stderr: {
          status: 'error',
          reason: 'invalid_arguments',
          message: '--merged-into takes a positive item ID; got "0".',
          data: { fields: ['--merged-into'] },
          next: [],
        },
      },
      {
        status: 2,
        stdout: '',
        stderr: {
          status: 'action_required',
          reason: 'missing_value',
          message: "option '--merged-into <ITEM>' argument missing",
          data: { inputs: ['--merged-into <ITEM>'] },
          next: [
            step(
              ...['items', 'complete', stays],
              ...['--json', '--merged-into', '<ITEM>'],
            ),
            help,
          ],
        },
      },
      {
        status: 1,
        stdout: '',
        stderr: {
          status: 'error',
          reason: 'completed_into_cycle',
          message: `#${stays} cannot be completed into #${ended}: #${ended} was completed into #${stays}.`,
          data: {},
          next: [step('items', 'inspect', ended)],
        },
      },
    ],
  );
  assert.deepEqual((await home.agentBacklog(alpha, list)).json(), before);
});

test('the help of items complete says when to use --duplicate-of and when --merged-into', async (t) => {
  await using home = await CLI.home(t.signal);

  const shown = await home.agentBacklog(home.path, [
    'items',
    'complete',
    '--help',
    '--json',
  ]);

  assert.deepEqual(commandHelpResult.parse(shown.json()).options.slice(0, 2), [
    {
      flags: '--duplicate-of <ITEM>',
      description: 'It was filed for the same problem or change as this item',
    },
    {
      flags: '--merged-into <ITEM>',
      description:
        'It was a different request, and this item took over its work',
    },
  ]);
});

test('items delete of an item that others were completed into fails with item_has_dependents, names them, and deletes nothing', async (t) => {
  await using home = await CLI.home(t.signal);
  const alpha = await home.gitRepository('alpha');
  const stays = await home.filedItem(alpha, 'stays');
  const first = await home.filedItem(alpha, 'filed twice');
  const second = await home.filedItem(alpha, 'filed a third time');
  for (const [item, option] of [
    [first, '--duplicate-of'],
    [second, '--merged-into'],
  ] as const) {
    await home.agentBacklog(alpha, [
      ...['items', 'complete', String(item.id)],
      ...[option, String(stays.id)],
    ]);
  }

  const deleted = await home.agentBacklog(alpha, [
    'items',
    'delete',
    String(stays.id),
    '--yes',
    '--json',
  ]);

  assert.deepEqual(deleted.refusal(), {
    status: 1,
    stdout: '',
    stderr: {
      status: 'error',
      reason: 'item_has_dependents',
      message: `#${stays.id} cannot be deleted: #${first.id}, #${second.id} were completed into it.`,
      data: { completedItems: [first.id, second.id] },
      next: [first.id, second.id].map((id) => ({
        command: `agent-backlog items inspect ${id}`,
        argv: ['items', 'inspect', String(id)],
      })),
    },
  });
  const inspected = await home.agentBacklog(alpha, [
    'items',
    'inspect',
    String(stays.id),
    '--json',
  ]);
  assert.equal(inspected.status, 0, inspected.stderr);
});
