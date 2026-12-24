import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { TemporaryFiles } from '@zukhruf/fs';

import { BacklogRepository } from '@agent-backlog/backlog-store';

import {
  commandHelpResult,
  errorResult,
  helpResult,
  inspectedItemResult,
  itemResult,
  itemsResult,
  parseJson,
} from '../testing/cli-results.ts';
import { cliUnderTest } from '../testing/tested-cli.ts';

const CLI = cliUnderTest(import.meta.url);

// HOME points the CLI at a backlog database inside the test's own folder; the
// CLI runs outside any Claude Code session.
function agentBacklog(home: string, cwd: string, args: string[]) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) =>
        name !== 'CLAUDE_CODE_SESSION_ID' &&
        name !== 'AGENT_BACKLOG_URL' &&
        name !== 'OPENROUTER_API_KEY',
    ),
  );
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    ['--no-warnings', CLI, ...args],
    { cwd, env: { ...env, HOME: home }, encoding: 'utf8' },
  );
  return { status, stdout, stderr };
}

async function gitRepository(root: string, name: string) {
  const directory = join(root, name);
  await mkdir(directory);
  execFileSync('git', ['init', '--quiet'], { cwd: directory });
  return directory;
}

function create(home: string, cwd: string, title: string, ...more: string[]) {
  const created = agentBacklog(home, cwd, [
    'items',
    'create',
    '--title',
    title,
    '--kind',
    'debt',
    '--work-type',
    'internal',
    ...more,
    '--json',
  ]);
  assert.equal(created.status, 0, created.stderr);
  return inspectedItemResult.parse(JSON.parse(created.stdout)).item;
}

const NO_PAGE = { next: null };

test('items update with an option of another command fails with unknown_option and changes nothing', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-errors-',
  );
  const home = folder.path;
  const alpha = await gitRepository(home, 'alpha');
  const { id } = create(home, alpha, 'keeps its fields');
  const inspect = ['items', 'inspect', String(id), '--json'];
  const before = agentBacklog(home, alpha, inspect);

  const withNote = agentBacklog(home, alpha, [
    'items',
    'update',
    String(id),
    '--note',
    'x',
    '--json',
  ]);
  const withStatus = agentBacklog(home, alpha, [
    'items',
    'update',
    String(id),
    '--status',
    'done',
    '--json',
  ]);

  assert.deepEqual(
    [withNote, withStatus].map((run) => ({
      ...run,
      stderr: parseJson(run.stderr),
    })),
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
  assert.equal(agentBacklog(home, alpha, inspect).stdout, before.stdout);
});

test('items create without a title under --json fails with missing_value, names every missing input and files nothing', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-errors-',
  );
  const home = folder.path;
  const alpha = await gitRepository(home, 'alpha');

  const created = agentBacklog(home, alpha, [
    'items',
    'create',
    '--kind',
    'debt',
    '--json',
  ]);

  assert.deepEqual(
    { ...created, stderr: parseJson(created.stderr) },
    {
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
    },
  );
  const items = agentBacklog(home, alpha, ['items', 'list', '--all', '--json']);
  assert.deepEqual(parseJson(items.stdout), {
    items: [],
    pagination: NO_PAGE,
  });
});

test('items delete under --json without --yes fails with confirmation_required and keeps the item', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-errors-',
  );
  const home = folder.path;
  const alpha = await gitRepository(home, 'alpha');
  const { id } = create(home, alpha, 'still here');

  const deleted = agentBacklog(home, alpha, [
    'items',
    'delete',
    String(id),
    '--json',
  ]);

  const effect = `Deletes item #${id} "still here" and its conditions; this cannot be undone.`;
  assert.deepEqual(
    { ...deleted, stderr: parseJson(deleted.stderr) },
    {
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
    },
  );
  const inspected = agentBacklog(home, alpha, [
    'items',
    'inspect',
    String(id),
    '--json',
  ]);
  assert.equal(inspected.status, 0, inspected.stderr);
});

test('items delete --dry-run plans the deletion and changes nothing; --yes deletes it and points at items list', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-errors-',
  );
  const home = folder.path;
  const alpha = await gitRepository(home, 'alpha');
  const { id } = create(home, alpha, 'filed by mistake');

  const planned = agentBacklog(home, alpha, [
    'items',
    'delete',
    String(id),
    '--dry-run',
    '--json',
  ]);
  const kept = agentBacklog(home, alpha, ['items', 'list', '--json']);
  const deleted = agentBacklog(home, alpha, [
    'items',
    'delete',
    String(id),
    '--yes',
    '--json',
  ]);
  const gone = agentBacklog(home, alpha, ['items', 'list', '--json']);

  const plan = itemResult.parse(JSON.parse(planned.stdout));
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
    itemsResult.parse(JSON.parse(kept.stdout)).items.map((item) => item.id),
    [id],
  );
  const { outcome, next } = itemResult.parse(JSON.parse(deleted.stdout));
  assert.deepEqual(
    { status: deleted.status, outcome, next },
    {
      status: 0,
      outcome: 'deleted',
      next: [{ command: 'agent-backlog items list', argv: ['items', 'list'] }],
    },
  );
  assert.deepEqual(parseJson(gone.stdout), { items: [], pagination: NO_PAGE });
});

test('items delete of an item that another item waits on fails with item_has_dependents and names the condition to remove', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-errors-',
  );
  const home = folder.path;
  const alpha = await gitRepository(home, 'alpha');
  const first = create(home, alpha, 'waited on');
  const second = create(home, alpha, 'waits', '--blocked-by', String(first.id));
  const [condition] = second.conditions;
  assert.ok(condition);

  const deleted = agentBacklog(home, alpha, [
    'items',
    'delete',
    String(first.id),
    '--yes',
    '--json',
  ]);

  assert.deepEqual(
    { ...deleted, stderr: parseJson(deleted.stderr) },
    {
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
    },
  );
  const inspected = agentBacklog(home, alpha, [
    'items',
    'inspect',
    String(first.id),
    '--json',
  ]);
  assert.equal(inspected.status, 0, inspected.stderr);
});

test('an unknown command fails with unknown_command and exit 2', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-errors-',
  );
  const home = folder.path;
  const alpha = await gitRepository(home, 'alpha');

  const atRoot = agentBacklog(home, alpha, ['bogus', '--json']);
  const inGroup = agentBacklog(home, alpha, ['items', 'bogus', '--json']);

  assert.deepEqual(
    { ...atRoot, stderr: parseJson(atRoot.stderr) },
    {
      status: 2,
      stdout: '',
      stderr: {
        status: 'error',
        reason: 'unknown_command',
        message: 'Unknown command "bogus".',
        data: { segment: 'bogus' },
        next: [{ command: 'agent-backlog --help', argv: ['--help'] }],
      },
    },
  );
  assert.deepEqual(
    { ...inGroup, stderr: parseJson(inGroup.stderr) },
    {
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
    },
  );
});

test('a command of the old grammar fails with unknown_command, runs nothing, and names the command that replaced it', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-errors-',
  );
  const home = folder.path;
  const alpha = await gitRepository(home, 'alpha');
  const { id } = create(home, alpha, 'stays open');

  const done = agentBacklog(home, alpha, ['done', String(id), '--json']);
  const moved = agentBacklog(home, alpha, [
    'repos',
    'move',
    'alpha',
    alpha,
    '--json',
  ]);

  assert.deepEqual(
    { ...done, stderr: parseJson(done.stderr) },
    {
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
    },
  );
  assert.deepEqual(
    { ...moved, stderr: parseJson(moved.stderr) },
    {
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
    },
  );
  const inspected = agentBacklog(home, alpha, [
    'items',
    'inspect',
    String(id),
    '--json',
  ]);
  assert.equal(
    itemResult.parse(JSON.parse(inspected.stdout)).item.status,
    'open',
  );
});

test('help --json lists every command with its operands, options, consent and result', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-errors-',
  );
  const home = folder.path;

  const all = agentBacklog(home, home, ['help', '--json']);
  const one = agentBacklog(home, home, [
    'conditions',
    'remove',
    '--help',
    '--json',
  ]);

  assert.equal(all.status, 0, all.stderr);
  assert.deepEqual(
    helpResult
      .parse(JSON.parse(all.stdout))
      .commands.map((command) => command.path),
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
  const help = commandHelpResult.parse(JSON.parse(one.stdout));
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

test('reads in a Git checkout that no write registered list nothing and register nothing', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-errors-',
  );
  const home = folder.path;
  const alpha = await gitRepository(home, 'alpha');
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

  const items = agentBacklog(home, alpha, ['items', '--json']);
  const ready = agentBacklog(home, alpha, ['ready', '--json']);
  const conditions = agentBacklog(home, alpha, ['conditions', '--json']);
  const stats = agentBacklog(home, alpha, ['items', 'stats', '--json']);
  const repositories = agentBacklog(home, alpha, ['repos', '--json']);

  assert.deepEqual(
    [items, ready, conditions].map((run) => ({
      status: run.status,
      result: parseJson(run.stdout),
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
  assert.partialDeepStrictEqual(parseJson(stats.stdout), {
    stats: { openTotal: 0 },
  });
  assert.deepEqual(parseJson(repositories.stdout), {
    repositories: [],
    pagination: NO_PAGE,
  });
});

test('a read outside a Git checkout without --repository fails with missing_repository', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-errors-',
  );
  const home = folder.path;
  const plain = join(home, 'plain');
  await mkdir(plain);

  const listed = agentBacklog(home, plain, ['items', 'list', '--json']);

  const { status, reason, next } = errorResult.parse(JSON.parse(listed.stderr));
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

test('an option of a command before the command name fails with unknown_option, while --json there runs the command', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-errors-',
  );
  const home = folder.path;
  const alpha = await gitRepository(home, 'alpha');
  const { id } = create(home, alpha, 'listed');

  const before = agentBacklog(home, alpha, [
    '--repository',
    'alpha',
    'items',
    'list',
    '--json',
  ]);
  const global = agentBacklog(home, alpha, ['--json', 'items', 'list']);

  assert.deepEqual(
    { ...before, stderr: parseJson(before.stderr) },
    {
      status: 2,
      stdout: '',
      stderr: {
        status: 'error',
        reason: 'unknown_option',
        message: "unknown option '--repository'",
        data: { option: '--repository' },
        next: [{ command: 'agent-backlog --help', argv: ['--help'] }],
      },
    },
  );
  assert.deepEqual(
    {
      status: global.status,
      ids: itemsResult
        .parse(JSON.parse(global.stdout))
        .items.map((item) => item.id),
    },
    { status: 0, ids: [id] },
  );
});

test('an option without its value fails with missing_value, names the option and files nothing', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-errors-',
  );
  const home = folder.path;
  const alpha = await gitRepository(home, 'alpha');

  const created = agentBacklog(home, alpha, [
    'items',
    'create',
    '--title',
    'x',
    '--kind',
    '--json',
  ]);

  assert.deepEqual(
    { ...created, stderr: parseJson(created.stderr) },
    {
      status: 2,
      stdout: '',
      stderr: {
        status: 'action_required',
        reason: 'missing_value',
        message: "option '--kind <KIND>' argument missing",
        data: { inputs: ['--kind <KIND>'] },
        next: [
          {
            command:
              'agent-backlog items create --title x --json --kind <KIND>',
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
    },
  );
  const items = agentBacklog(home, alpha, ['items', 'list', '--all', '--json']);
  assert.deepEqual(parseJson(items.stdout), {
    items: [],
    pagination: NO_PAGE,
  });
});

test('items delete of an item that others were completed into fails with item_has_dependents, names them, and deletes nothing', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-errors-',
  );
  const home = folder.path;
  const alpha = await gitRepository(home, 'alpha');
  const stays = create(home, alpha, 'stays');
  const first = create(home, alpha, 'filed twice');
  const second = create(home, alpha, 'filed a third time');
  {
    // No command completes an item into another, so the store does it.
    const store = new BacklogRepository(join(home, '.agent-backlog'));
    try {
      store.complete(first.id, { kind: 'duplicate', itemId: stays.id });
      store.complete(second.id, { kind: 'merged', itemId: stays.id });
    } finally {
      store.close();
    }
  }

  const deleted = agentBacklog(home, alpha, [
    'items',
    'delete',
    String(stays.id),
    '--yes',
    '--json',
  ]);

  assert.deepEqual(
    { ...deleted, stderr: parseJson(deleted.stderr) },
    {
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
    },
  );
  const inspected = agentBacklog(home, alpha, [
    'items',
    'inspect',
    String(stays.id),
    '--json',
  ]);
  assert.equal(inspected.status, 0, inspected.stderr);
});
