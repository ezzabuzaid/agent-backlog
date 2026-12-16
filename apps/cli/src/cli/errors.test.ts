import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { TemporaryFiles } from '@zukhruf/fs';

import { cliUnderTest } from '../testing/cli-under-test.ts';

const CLI = cliUnderTest(import.meta.url);

// HOME points the CLI at a backlog database inside the test's own folder; the
// CLI runs outside any Claude Code session.
function agentBacklog(home: string, cwd: string, args: string[]) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) =>
        name !== 'CLAUDE_CODE_SESSION_ID' && name !== 'AGENT_BACKLOG_URL',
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

function add(home: string, cwd: string, title: string, ...more: string[]) {
  const added = agentBacklog(home, cwd, [
    'add',
    title,
    '--kind',
    'debt',
    '--work-type',
    'internal',
    ...more,
    '--json',
  ]);
  assert.equal(added.status, 0, added.stderr);
  const item: { id: number; conditions: { id: number }[] } = JSON.parse(
    added.stdout,
  );
  return item;
}

test('update with an option of another command fails with unknown_option and changes nothing', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-errors-',
  );
  const home = folder.path;
  const alpha = await gitRepository(home, 'alpha');
  const { id } = add(home, alpha, 'keeps its fields');
  const before = agentBacklog(home, alpha, ['show', String(id), '--json']);

  const withNote = agentBacklog(home, alpha, [
    'update',
    String(id),
    '--note',
    'x',
    '--json',
  ]);
  const withStatus = agentBacklog(home, alpha, [
    'update',
    String(id),
    '--status',
    'done',
    '--json',
  ]);

  for (const [run, option] of [
    [withNote, '--note'],
    [withStatus, '--status'],
  ] as const) {
    assert.deepEqual(
      { ...run, stderr: JSON.parse(run.stderr) },
      {
        status: 2,
        stdout: '',
        stderr: {
          status: 'error',
          reason: 'unknown_option',
          message: `unknown option '${option}'`,
          data: { option },
          next: [
            {
              command: 'agent-backlog update --help',
              argv: ['update', '--help'],
            },
          ],
        },
      },
    );
  }
  assert.equal(
    agentBacklog(home, alpha, ['show', String(id), '--json']).stdout,
    before.stdout,
  );
});

test('add without a title under --json fails with missing_value, names every missing input and files nothing', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-errors-',
  );
  const home = folder.path;
  const alpha = await gitRepository(home, 'alpha');

  const added = agentBacklog(home, alpha, ['add', '--kind', 'debt', '--json']);

  assert.deepEqual(
    { ...added, stderr: JSON.parse(added.stderr) },
    {
      status: 2,
      stdout: '',
      stderr: {
        status: 'action_required',
        reason: 'missing_value',
        message: 'Missing --title <title>, --work-type <work-type>.',
        data: { inputs: ['--title <title>', '--work-type <work-type>'] },
        next: [
          {
            command:
              'agent-backlog add --kind debt --json --title <title> --work-type <work-type>',
            argv: [
              'add',
              '--kind',
              'debt',
              '--json',
              '--title',
              '<title>',
              '--work-type',
              '<work-type>',
            ],
          },
        ],
      },
    },
  );
  const items = agentBacklog(home, alpha, ['list', '--all-repos', '--json']);
  assert.deepEqual(JSON.parse(items.stdout), []);
});

test('remove under --json without --yes fails with confirmation_required and keeps the item', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-errors-',
  );
  const home = folder.path;
  const alpha = await gitRepository(home, 'alpha');
  const { id } = add(home, alpha, 'still here');

  const removed = agentBacklog(home, alpha, ['remove', String(id), '--json']);

  const effect = `Removes item #${id} "still here" and its conditions.`;
  assert.deepEqual(
    { ...removed, stderr: JSON.parse(removed.stderr) },
    {
      status: 2,
      stdout: '',
      stderr: {
        status: 'action_required',
        reason: 'confirmation_required',
        message: 'Remove "still here"? Rerun with --yes to confirm.',
        data: { effects: [effect] },
        next: [
          {
            command: `agent-backlog remove ${id} --json --yes`,
            argv: ['remove', String(id), '--json', '--yes'],
            when: `Only after a human approves: ${effect}`,
          },
        ],
        userActionRequired: true,
      },
    },
  );
  const shown = agentBacklog(home, alpha, ['show', String(id), '--json']);
  assert.equal(shown.status, 0, shown.stderr);
});

test('remove of an item that another item waits on fails with item_has_dependents and names the condition', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-errors-',
  );
  const home = folder.path;
  const alpha = await gitRepository(home, 'alpha');
  const first = add(home, alpha, 'waited on');
  const second = add(home, alpha, 'waits', '--after', String(first.id));
  const [condition] = second.conditions;
  assert.ok(condition);

  const removed = agentBacklog(home, alpha, [
    'remove',
    String(first.id),
    '--yes',
    '--json',
  ]);

  assert.deepEqual(
    { ...removed, stderr: JSON.parse(removed.stderr) },
    {
      status: 1,
      stdout: '',
      stderr: {
        status: 'error',
        reason: 'item_has_dependents',
        message: `#${first.id} is a blocked-by condition of #${second.id} (condition ${condition.id}); mark it done instead of removing it.`,
        data: { conditions: [{ id: condition.id, itemId: second.id }] },
        next: [
          {
            command: `agent-backlog show ${second.id}`,
            argv: ['show', String(second.id)],
          },
        ],
      },
    },
  );
  const shown = agentBacklog(home, alpha, ['show', String(first.id), '--json']);
  assert.equal(shown.status, 0, shown.stderr);
});

test('an unknown command fails with unknown_command and exit 2', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-errors-',
  );
  const home = folder.path;
  const alpha = await gitRepository(home, 'alpha');

  const run = agentBacklog(home, alpha, ['bogus', '--json']);

  assert.deepEqual(
    { ...run, stderr: JSON.parse(run.stderr) },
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
});

test('an option of a command before the command name fails with unknown_option, while --json there runs the command', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-errors-',
  );
  const home = folder.path;
  const alpha = await gitRepository(home, 'alpha');
  const { id } = add(home, alpha, 'listed');

  const before = agentBacklog(home, alpha, [
    '--repo',
    'alpha',
    'list',
    '--json',
  ]);
  const global = agentBacklog(home, alpha, ['--json', 'list']);

  assert.deepEqual(
    { ...before, stderr: JSON.parse(before.stderr) },
    {
      status: 2,
      stdout: '',
      stderr: {
        status: 'error',
        reason: 'unknown_option',
        message: "unknown option '--repo'",
        data: { option: '--repo' },
        next: [{ command: 'agent-backlog --help', argv: ['--help'] }],
      },
    },
  );
  assert.deepEqual(
    {
      status: global.status,
      ids: JSON.parse(global.stdout).map((item: { id: number }) => item.id),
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

  const added = agentBacklog(home, alpha, ['add', 'x', '--kind', '--json']);

  assert.deepEqual(
    { ...added, stderr: JSON.parse(added.stderr) },
    {
      status: 2,
      stdout: '',
      stderr: {
        status: 'action_required',
        reason: 'missing_value',
        message: "option '-k, --kind <kind>' argument missing",
        data: { inputs: ['--kind <kind>'] },
        next: [
          {
            command: 'agent-backlog add x --json --kind <kind>',
            argv: ['add', 'x', '--json', '--kind', '<kind>'],
          },
          { command: 'agent-backlog add --help', argv: ['add', '--help'] },
        ],
      },
    },
  );
  assert.equal(agentBacklog(home, alpha, ['list', '--json']).stdout, '[]\n');
});
