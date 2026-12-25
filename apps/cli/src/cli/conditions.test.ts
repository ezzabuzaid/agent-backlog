import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  type InspectedItem,
  addedConditionsResult,
  conditionResult,
  errorResult,
  inspectedItemResult,
} from '../testing/cli-results.ts';
import { type CliHome, TestedCli } from '../testing/tested-cli.ts';

const CLI = new TestedCli(import.meta.url);

async function create(
  home: CliHome,
  cwd: string,
  title: string,
  ...more: string[]
) {
  const created = await home.agentBacklog(cwd, [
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
  return inspectedItemResult.parse(created.json()).item;
}

async function inspect(home: CliHome, cwd: string, id: number) {
  return inspectedItemResult.parse(
    (
      await home.agentBacklog(cwd, ['items', 'inspect', String(id), '--json'])
    ).json(),
  ).item;
}

function firstCondition(item: InspectedItem) {
  const [condition] = item.conditions;
  assert.ok(condition, `item #${item.id} has no condition`);
  return condition;
}

test('removing a mistaken blocked-by condition makes its item ready and lets the reverse condition in (#8707, #8253)', async (t) => {
  await using home = await CLI.home(t.signal);
  const alpha = await home.gitRepository('alpha');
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
    '--json',
  ];
  const refused = await home.agentBacklog(alpha, reverse);

  const removed = await home.agentBacklog(alpha, [
    'conditions',
    'remove',
    String(mistake.id),
    '--json',
  ]);
  const freed = await inspect(home, alpha, second.id);
  const added = await home.agentBacklog(alpha, reverse);

  assert.equal(second.readiness, 'waiting');
  assert.equal(
    errorResult.parse(refused.refusal().stderr).reason,
    'blocked_by_cycle',
  );
  const result = conditionResult.parse(removed.json());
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
  const reversed = addedConditionsResult.parse(added.json());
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

test('removing an answered decision needs --yes, because it holds the answer, and then removes it', async (t) => {
  await using home = await CLI.home(t.signal);
  const alpha = await home.gitRepository('alpha');
  const item = await create(home, alpha, 'asks', '--question', 'Now or later?');
  const decision = firstCondition(item);
  const answered = await home.agentBacklog(alpha, [
    'conditions',
    'resolve',
    String(decision.id),
    '--message',
    'Later',
    '--json',
  ]);
  assert.equal(answered.status, 0, answered.stderr);

  const unconfirmed = await home.agentBacklog(alpha, [
    'conditions',
    'remove',
    String(decision.id),
    '--json',
  ]);
  const kept = await inspect(home, alpha, item.id);
  const confirmed = await home.agentBacklog(alpha, [
    'conditions',
    'remove',
    String(decision.id),
    '--yes',
    '--json',
  ]);

  const effects = [
    `Removes condition #${decision.id} (decision "Now or later?") of item #${item.id}.`,
    'Its answer "Later" is kept only in the record of removed conditions.',
  ];
  const refusal = unconfirmed.refusal().stderr;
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
  assert.partialDeepStrictEqual(confirmed.json(), {
    outcome: 'removed',
    condition: { answer: { text: 'Later' } },
  });
  assert.deepEqual((await inspect(home, alpha, item.id)).conditions, []);
});

test('conditions remove --dry-run plans the removal and changes nothing', async (t) => {
  await using home = await CLI.home(t.signal);
  const alpha = await home.gitRepository('alpha');
  const item = await create(
    home,
    alpha,
    'held',
    '--event',
    'the release ships',
  );
  const event = firstCondition(item);

  const planned = await home.agentBacklog(alpha, [
    'conditions',
    'remove',
    String(event.id),
    '--dry-run',
    '--json',
  ]);

  const result = conditionResult.parse(planned.json());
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

test('conditions resolve of a blocked-by condition fails with condition_checked_by_tool and names conditions remove', async (t) => {
  await using home = await CLI.home(t.signal);
  const alpha = await home.gitRepository('alpha');
  const blocker = await create(home, alpha, 'blocker');
  const blocked = await create(
    home,
    alpha,
    'blocked',
    '--blocked-by',
    String(blocker.id),
  );
  const condition = firstCondition(blocked);

  const resolved = await home.agentBacklog(alpha, [
    'conditions',
    'resolve',
    String(condition.id),
    '--message',
    'it is fine',
    '--json',
  ]);

  const error = errorResult.parse(resolved.refusal().stderr);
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

test('conditions remove of a condition that does not exist fails with condition_not_found', async (t) => {
  await using home = await CLI.home(t.signal);
  const alpha = await home.gitRepository('alpha');

  const removed = await home.agentBacklog(alpha, [
    'conditions',
    'remove',
    '4242',
    '--json',
  ]);

  assert.deepEqual(
    { status: removed.status, stderr: removed.refusal().stderr },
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

test('a second question on an item whose first is not answered names the open decision and the command that answers it', async (t) => {
  await using home = await CLI.home(t.signal);
  const alpha = await home.gitRepository('alpha');
  const item = await create(
    home,
    alpha,
    'needs a ruling',
    '--question',
    'Which clock?',
  );
  const open = firstCondition(item);

  const second = await home.agentBacklog(alpha, [
    'conditions',
    'add',
    String(item.id),
    '--question',
    'Which name?',
    '--json',
  ]);

  assert.equal(second.status, 1, second.stdout);
  assert.equal(second.stdout, '');
  const refusal = errorResult.parse(second.refusal().stderr);
  assert.equal(refusal.reason, 'decision_already_open');
  assert.deepEqual(refusal.data, { condition: open.id });
  assert.deepEqual(
    refusal.next.map((next) => next.command),
    [`agent-backlog conditions resolve ${open.id} --message <TEXT>`],
  );
  assert.equal((await inspect(home, alpha, item.id)).conditions.length, 1);
});
