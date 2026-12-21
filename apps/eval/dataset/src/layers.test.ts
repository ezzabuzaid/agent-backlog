import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';

import { SQLiteDestination, View } from '@eltjs/elt-sqlite';
import { TemporaryFiles } from '@zukhruf/fs';

import { openBronze } from './bronze/bronze.ts';
import { silver } from './silver/silver.ts';
import type { Declaration } from './silver/warehouse.ts';

const layers = ['bronze', 'silver', 'gold'] as const;
type Layer = (typeof layers)[number];

await using folder = await new TemporaryFiles().directory('layers-');
const { tables } = await openBronze({
  root: join(folder.path, 'claude'),
  path: join(folder.path, 'warehouse.sqlite'),
});
const bronze: ReadonlySet<string> = new Set(tables.keys());

function findLayer(name: string): Layer | undefined {
  if (bronze.has(name)) return 'bronze';
  return layers.find((layer) => name.startsWith(`${layer}_`));
}

/** Declares each dataset with a ref that records what it reads. */
function violations(
  declared: readonly (readonly [Layer, readonly Declaration[]])[],
): string[] {
  const into = new SQLiteDestination({ path: '/nowhere/warehouse.sqlite' });
  const found: string[] = [];
  for (const [layer, declarations] of declared)
    for (const declare of declarations) {
      const reads: string[] = [];
      const { name } = declare({
        ref: (input) => {
          reads.push(input);
          return into.table(input);
        },
        into,
      });
      if (findLayer(name) !== layer)
        found.push(`${name} is declared in ${layer} without its prefix`);
      for (const input of reads) {
        const from = findLayer(input);
        if (from === undefined)
          found.push(`${name} reads ${input}, which no layer names`);
        else if (layers.indexOf(from) > layers.indexOf(layer))
          found.push(`${name} of ${layer} reads ${input} of ${from}`);
      }
    }
  return found;
}

function view(name: string, input: string): Declaration {
  return ({ ref, into }) =>
    new View({
      into,
      name,
      description: 'A query of one table.',
      columns: { id: 'The id.' },
      sql: `SELECT id FROM "${ref(input).name}"`,
    });
}

test('every derived dataset carries its layer and reads its own layer or an earlier one', () => {
  const declared = [['silver', silver]] as const;

  const found = violations(declared);

  assert.deepEqual(found, []);
});

test('a silver dataset that reads a gold table fails', () => {
  const declared = [
    ['silver', [view('silver_lookups', 'gold_queries')]],
  ] as const;

  const found = violations(declared);

  assert.deepEqual(found, [
    'silver_lookups of silver reads gold_queries of gold',
  ]);
});

test('a gold dataset may read silver and bronze', () => {
  const declared = [
    [
      'gold',
      [
        view('gold_queries', 'silver_backlog_calls_parts'),
        view('gold_sessions', 'sessions'),
      ],
    ],
  ] as const;

  const found = violations(declared);

  assert.deepEqual(found, []);
});

test('a dataset without its layer prefix, or reading a table no layer names, fails', () => {
  const declared = [
    ['silver', [view('lookups', 'tool_calls'), view('silver_x', 'items')]],
  ] as const;

  const found = violations(declared);

  assert.deepEqual(found, [
    'lookups is declared in silver without its prefix',
    'silver_x reads items, which no layer names',
  ]);
});
