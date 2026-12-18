import assert from 'node:assert/strict';
import { hash } from 'node:crypto';
import { join } from 'node:path';
import test from 'node:test';

import { Connection, Copy, IterableSource, Pipeline } from '@eltjs/elt';
import {
  ComputedDataset,
  SQLiteDestination,
  SQLiteSyncHistory,
  warehouse,
} from '@eltjs/elt-sqlite';
import { SemaphoreSlim } from '@zukhruf/async';
import { TemporaryFiles } from '@zukhruf/fs';
import { open } from '@zukhruf/sqlite-open';

import { GroupRoles, InvalidDeclaration } from './index.ts';

type Group = { query_id: string; group_key: string };

function warehouseAt(path: string) {
  const destination = new SQLiteDestination({ path });
  using database = open(path);
  warehouse.apply(database, { rows: 'keep' });
  return destination;
}

// One pass that copies `groups` into the warehouse and refreshes the roles.
async function assignRoles(
  destination: SQLiteDestination,
  groups: readonly Group[],
  { salt, devShare }: { salt: string; devShare: number },
) {
  const source = new IterableSource({
    identity: 'query-groups',
    streams: {
      query_groups: {
        description: 'The group of each query.',
        jsonSchema: {
          type: 'object',
          description: 'A query and its group.',
          properties: {
            query_id: { type: 'string', description: 'Query id.' },
            group_key: { type: 'string', description: 'Group key.' },
          },
          required: ['query_id', 'group_key'],
        },
        primaryKey: ['query_id'],
        snapshot: () => groups,
      },
    },
  });
  const table = destination.table('query_groups');
  await new Pipeline({
    clock: globalThis,
    history: new SQLiteSyncHistory(),
    connections: [
      new Connection({
        name: 'query-groups',
        source,
        destination,
        steps: [
          new Copy(source.streams.query_groups, table, {
            id: 'query_groups',
            syncMode: 'incremental',
            destinationSyncMode: 'append_dedup',
          }),
        ],
      }),
    ],
    derived: [
      new ComputedDataset({
        into: destination,
        name: 'query_roles',
        description: 'The role of each query.',
        from: [table],
        compute: new GroupRoles({ salt, devShare, groups: table }),
      }),
    ],
    admission: new SemaphoreSlim(1),
  }).run();
  using database = open(destination.path, { readOnly: true });
  return Object.fromEntries(
    database
      .prepare('SELECT query_id, role FROM query_roles ORDER BY query_id')
      .all()
      .map(({ query_id, role }) => [String(query_id), String(role)]),
  );
}

function expectedRole(salt: string, group: string, devShare: number) {
  const first = hash('sha256', `${salt}:${group}`, 'buffer').readUInt8(0);
  return first < devShare * 256 ? 'dev' : 'test';
}

test('every query of one group gets the same role', async () => {
  await using scratch = await new TemporaryFiles().directory('group-roles-');
  const destination = warehouseAt(join(scratch.path, 'warehouse.sqlite'));
  const groups = Array.from({ length: 40 }, (_, index) => ({
    query_id: `q${index}`,
    group_key: `session-${index % 8}`,
  }));

  const roles = await assignRoles(destination, groups, {
    salt: 'roles-test',
    devShare: 0.5,
  });

  const byGroup = Map.groupBy(groups, ({ group_key }) => group_key);
  for (const [group, members] of byGroup)
    assert.equal(
      new Set(members.map(({ query_id }) => roles[query_id])).size,
      1,
      `group ${group} has more than one role`,
    );
  assert.equal(Object.keys(roles).length, groups.length);
});

test('a query role is dev when the first sha256 byte of salt:group is below the dev share of 256, else test', async () => {
  await using scratch = await new TemporaryFiles().directory('group-roles-');
  const destination = warehouseAt(join(scratch.path, 'warehouse.sqlite'));
  const salt = 'agent-backlog-search';
  const devShare = 0.3;
  const groups = Array.from({ length: 30 }, (_, index) => ({
    query_id: `q${index}`,
    group_key: `group-${index}`,
  }));

  const roles = await assignRoles(destination, groups, { salt, devShare });

  assert.deepEqual(
    roles,
    Object.fromEntries(
      groups.map(({ query_id, group_key }) => [
        query_id,
        expectedRole(salt, group_key, devShare),
      ]),
    ),
  );
  assert.deepEqual(new Set(Object.values(roles)), new Set(['dev', 'test']));
});

test('adding new groups never changes the role of an existing query', async () => {
  await using scratch = await new TemporaryFiles().directory('group-roles-');
  const destination = warehouseAt(join(scratch.path, 'warehouse.sqlite'));
  const options = { salt: 'roles-test', devShare: 0.5 };
  const first = Array.from({ length: 20 }, (_, index) => ({
    query_id: `q${index}`,
    group_key: `group-${index}`,
  }));
  const before = await assignRoles(destination, first, options);

  const after = await assignRoles(
    destination,
    [
      ...first,
      ...Array.from({ length: 20 }, (_, index) => ({
        query_id: `new-${index}`,
        group_key: `new-group-${index}`,
      })),
    ],
    options,
  );

  assert.equal(Object.keys(after).length, 40);
  for (const [query, role] of Object.entries(before))
    assert.equal(after[query], role, `query ${query} changed its role`);
});

test('changing the salt or the dev share changes what the rule says made each role', async () => {
  const table = new SQLiteDestination({ path: ':memory:' }).table(
    'query_groups',
  );
  const made = (salt: string, devShare: number) =>
    new GroupRoles({ salt, devShare, groups: table }).madeBy();

  const original = await made('a', 0.5);

  assert.equal(await made('a', 0.5), original);
  assert.notEqual(await made('b', 0.5), original);
  assert.notEqual(await made('a', 0.4), original);
});

test('a dev share of 0 is refused with InvalidDeclaration', () => {
  const table = new SQLiteDestination({ path: ':memory:' }).table(
    'query_groups',
  );

  assert.throws(
    () => new GroupRoles({ salt: 'a', devShare: 0, groups: table }),
    InvalidDeclaration,
  );
});

test('a dev share of 1 is refused with InvalidDeclaration', () => {
  const table = new SQLiteDestination({ path: ':memory:' }).table(
    'query_groups',
  );

  assert.throws(
    () => new GroupRoles({ salt: 'a', devShare: 1, groups: table }),
    InvalidDeclaration,
  );
});

test('a dev share that is not a number is refused with InvalidDeclaration', () => {
  const table = new SQLiteDestination({ path: ':memory:' }).table(
    'query_groups',
  );

  assert.throws(
    () => new GroupRoles({ salt: 'a', devShare: Number.NaN, groups: table }),
    InvalidDeclaration,
  );
});
