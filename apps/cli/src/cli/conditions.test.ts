import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { TemporaryFiles } from '@zukhruf/fs';
import { Command } from '@zukhruf/process';

import {
  type InspectedItem,
  addedConditionsResult,
  conditionResult,
  errorResult,
  inspectedItemResult,
  parseJson,
} from '../testing/cli-results.ts';
import { cliUnderTest } from '../testing/tested-cli.ts';

const CLI = cliUnderTest(import.meta.url);

// HOME points the CLI at a backlog database inside the test's own folder; the
// CLI runs outside any Claude Code session and opens no npm registry.
async function agentBacklog(home: string, cwd: string, args: string[]) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) =>
        name !== 'CLAUDE_CODE_SESSION_ID' &&
        name !== 'AGENT_BACKLOG_URL' &&
        name !== 'OPENROUTER_API_KEY',
    ),
  );
  const {
    exitCode: status,
    stdout,
    stderr,
  } = await new Command(
    process.execPath,
    ['--no-warnings', CLI, ...args, '--json'],
    { cwd, env: { ...env, HOME: home }, clock: globalThis },
  ).run();
  return { status, stdout, stderr };
}

async function gitRepository(root: string, name: string) {
  const directory = join(root, name);
  await mkdir(directory);
  execFileSync('git', ['init', '--quiet'], { cwd: directory });
  return directory;
}

async function create(
  home: string,
  cwd: string,
  title: string,
  ...more: string[]
) {
  const created = await agentBacklog(home, cwd, [
    'items',
    'create',
    '--title',
    title,
    '--kind',
    'debt',
    '--work-type',
    'internal',
    ...more,
  ]);
  assert.equal(created.status, 0, created.stderr);
  return inspectedItemResult.parse(JSON.parse(created.stdout)).item;
}

async function inspect(home: string, cwd: string, id: number) {
  return inspectedItemResult.parse(
    JSON.parse(
      (await agentBacklog(home, cwd, ['items', 'inspect', String(id)])).stdout,
    ),
  ).item;
}

function firstCondition(item: InspectedItem) {
  const [condition] = item.conditions;
  assert.ok(condition, `item #${item.id} has no condition`);
  return condition;
}

test('removing a mistaken blocked-by condition makes its item ready and lets the reverse condition in (#8707, #8253)', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-conditions-',
  );
  const home = folder.path;
  const alpha = await gitRepository(home, 'alpha');
  const first = await create(home, alpha, 'should wait');
  const second = await create(
    home,
    alpha,
    'was blocked by mistake',
    '--blocked-by',
    String(first.id),
  );
  const mistake = firstCondition(second);
  const reverse = [
    'conditions',
    'add',
    String(first.id),
    '--blocked-by',
    String(second.id),
  ];
  const refused = await agentBacklog(home, alpha, reverse);

  const removed = await agentBacklog(home, alpha, [
    'conditions',
    'remove',
    String(mistake.id),
  ]);
  const freed = await inspect(home, alpha, second.id);
  const added = await agentBacklog(home, alpha, reverse);

  assert.equal(second.readiness, 'waiting');
  assert.equal(
    errorResult.parse(JSON.parse(refused.stderr)).reason,
    'blocked_by_cycle',
  );
  const result = conditionResult.parse(JSON.parse(removed.stdout));
  assert.deepEqual(
    {
      status: removed.status,
      outcome: result.outcome,
      condition: [result.condition.id, result.condition.kind],
      next: result.next,
    },
    {
      status: 0,
      outcome: 'removed',
      condition: [mistake.id, 'blocked-by'],
      next: [
        {
          command: `agent-backlog items inspect ${second.id}`,
          argv: ['items', 'inspect', String(second.id)],
        },
      ],
    },
  );
  assert.deepEqual(
    { readiness: freed.readiness, conditions: freed.conditions },
    { readiness: 'ready', conditions: [] },
  );
  const reversed = addedConditionsResult.parse(JSON.parse(added.stdout));
  assert.deepEqual(
    {
      status: added.status,
      outcome: reversed.outcome,
      readiness: reversed.item.readiness,
      added: reversed.conditions.map((condition) => [
        condition.kind,
        condition.blockingItemId,
      ]),
    },
    {
      status: 0,
      outcome: 'added',
      readiness: 'waiting',
      added: [['blocked-by', second.id]],
    },
  );
});

test('removing an answered decision needs --yes, because it holds the answer, and then removes it', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-conditions-',
  );
  const home = folder.path;
  const alpha = await gitRepository(home, 'alpha');
  const item = await create(home, alpha, 'asks', '--question', 'Now or later?');
  const decision = firstCondition(item);
  const answered = await agentBacklog(home, alpha, [
    'conditions',
    'resolve',
    String(decision.id),
    '--message',
    'Later',
  ]);
  assert.equal(answered.status, 0, answered.stderr);

  const unconfirmed = await agentBacklog(home, alpha, [
    'conditions',
    'remove',
    String(decision.id),
  ]);
  const kept = await inspect(home, alpha, item.id);
  const confirmed = await agentBacklog(home, alpha, [
    'conditions',
    'remove',
    String(decision.id),
    '--yes',
  ]);

  const effects = [
    `Removes condition #${decision.id} (decision "Now or later?") of item #${item.id}.`,
    'Its answer "Later" is kept only in the record of removed conditions.',
  ];
  const refusal = parseJson(unconfirmed.stderr);
  assert.deepEqual(
    { status: unconfirmed.status, stdout: unconfirmed.stdout, refusal },
    {
      status: 2,
      stdout: '',
      refusal: {
        status: 'action_required',
        reason: 'confirmation_required',
        message: `Remove condition ${decision.id} (decision "Now or later?") with its answer "Later"? Rerun with --yes to confirm.`,
        data: { effects },
        next: [
          {
            command: `agent-backlog conditions remove ${decision.id} --json --yes`,
            argv: [
              'conditions',
              'remove',
              String(decision.id),
              '--json',
              '--yes',
            ],
            when: `Only after a human approves: ${effects.join(' ')}`,
          },
        ],
        userActionRequired: true,
      },
    },
  );
  assert.deepEqual(
    kept.conditions.map((condition) => condition.id),
    [decision.id],
  );
  assert.equal(confirmed.status, 0);
  assert.partialDeepStrictEqual(parseJson(confirmed.stdout), {
    outcome: 'removed',
    condition: { answer: { text: 'Later' } },
  });
  assert.deepEqual((await inspect(home, alpha, item.id)).conditions, []);
});

test('conditions remove --dry-run plans the removal and changes nothing', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-conditions-',
  );
  const home = folder.path;
  const alpha = await gitRepository(home, 'alpha');
  const item = await create(
    home,
    alpha,
    'held',
    '--event',
    'the release ships',
  );
  const event = firstCondition(item);

  const planned = await agentBacklog(home, alpha, [
    'conditions',
    'remove',
    String(event.id),
    '--dry-run',
  ]);

  const result = conditionResult.parse(JSON.parse(planned.stdout));
  assert.deepEqual(
    {
      status: planned.status,
      outcome: result.outcome,
      condition: result.condition.id,
      effects: result.effects,
    },
    {
      status: 0,
      outcome: 'planned',
      condition: event.id,
      effects: [
        `Removes condition #${event.id} (until "the release ships") of item #${item.id}.`,
      ],
    },
  );
  const after = await inspect(home, alpha, item.id);
  assert.deepEqual(
    {
      readiness: after.readiness,
      conditions: after.conditions.map((condition) => condition.id),
    },
    { readiness: 'waiting', conditions: [event.id] },
  );
});

test('conditions resolve of a blocked-by condition fails with condition_checked_by_tool and names conditions remove', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-conditions-',
  );
  const home = folder.path;
  const alpha = await gitRepository(home, 'alpha');
  const blocker = await create(home, alpha, 'blocker');
  const blocked = await create(
    home,
    alpha,
    'blocked',
    '--blocked-by',
    String(blocker.id),
  );
  const condition = firstCondition(blocked);

  const resolved = await agentBacklog(home, alpha, [
    'conditions',
    'resolve',
    String(condition.id),
    '--message',
    'it is fine',
  ]);

  const error = errorResult.parse(JSON.parse(resolved.stderr));
  assert.deepEqual(
    {
      status: resolved.status,
      stdout: resolved.stdout,
      reason: error.reason,
      data: error.data,
      next: error.next,
    },
    {
      status: 1,
      stdout: '',
      reason: 'condition_checked_by_tool',
      data: { condition: condition.id, kind: 'blocked-by' },
      next: [
        {
          command: `agent-backlog conditions remove ${condition.id}`,
          argv: ['conditions', 'remove', String(condition.id)],
        },
      ],
    },
  );
  assert.equal((await inspect(home, alpha, blocked.id)).readiness, 'waiting');
});

test('conditions remove of a condition that does not exist fails with condition_not_found', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-conditions-',
  );
  const home = folder.path;
  const alpha = await gitRepository(home, 'alpha');

  const removed = await agentBacklog(home, alpha, [
    'conditions',
    'remove',
    '4242',
  ]);

  assert.deepEqual(
    { status: removed.status, stderr: parseJson(removed.stderr) },
    {
      status: 1,
      stderr: {
        status: 'error',
        reason: 'condition_not_found',
        message: 'No condition #4242 was found.',
        data: {},
        next: [
          {
            command: 'agent-backlog conditions list',
            argv: ['conditions', 'list'],
          },
        ],
      },
    },
  );
});

test('a second question on an item whose first is not answered names the open decision and the command that answers it', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-conditions-',
  );
  const home = folder.path;
  const alpha = await gitRepository(home, 'alpha');
  const item = await create(
    home,
    alpha,
    'needs a ruling',
    '--question',
    'Which clock?',
  );
  const open = firstCondition(item);

  const second = await agentBacklog(home, alpha, [
    'conditions',
    'add',
    String(item.id),
    '--question',
    'Which name?',
  ]);

  assert.equal(second.status, 1, second.stdout);
  assert.equal(second.stdout, '');
  const refusal = errorResult.parse(JSON.parse(second.stderr));
  assert.equal(refusal.reason, 'decision_already_open');
  assert.deepEqual(refusal.data, { condition: open.id });
  assert.deepEqual(
    refusal.next.map((next) => next.command),
    [`agent-backlog conditions resolve ${open.id} --message <TEXT>`],
  );
  assert.equal((await inspect(home, alpha, item.id)).conditions.length, 1);
});
