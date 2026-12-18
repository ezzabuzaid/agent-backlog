import { join } from 'node:path';

import { DatasetCard } from '@zukhruf/evals/hugging-face';
import type { SchemaElement } from 'hyparquet';
import { fileWriter, parquetWriteRows } from 'hyparquet-writer';

import type { ItemHistory } from '../sources/backlog.ts';

export const CARD = 'README.md';

export const ITEM_HISTORY = 'item-history.parquet';

const STRING = { type: 'BYTE_ARRAY', converted_type: 'UTF8' } as const;

// apps/eval/search/src/search/item-history.ts parses the same columns: mirror a change in both.
const HISTORY: readonly SchemaElement[] = [
  { name: 'root', num_children: 3 },
  { name: '_id', ...STRING, repetition_type: 'REQUIRED' },
  { name: 'created_at_ms', type: 'INT64', repetition_type: 'REQUIRED' },
  {
    name: 'events',
    repetition_type: 'REQUIRED',
    converted_type: 'LIST',
    num_children: 1,
  },
  { name: 'list', repetition_type: 'REPEATED', num_children: 1 },
  { name: 'element', repetition_type: 'REQUIRED', num_children: 2 },
  { name: 'session', ...STRING, repetition_type: 'REQUIRED' },
  { name: 'at_ms', type: 'INT64', repetition_type: 'REQUIRED' },
];

export async function writeItemHistory(
  directory: string,
  items: Iterable<ItemHistory & { readonly id: string }>,
): Promise<void> {
  await parquetWriteRows({
    writer: fileWriter(join(directory, ITEM_HISTORY)),
    columns: [{ name: '_id' }, { name: 'created_at_ms' }, { name: 'events' }],
    schema: [...HISTORY],
    rows: Iterator.from(items).map(({ id, createdAtMs, events }) => ({
      _id: id,
      created_at_ms: BigInt(createdAtMs),
      events: events.map(({ session, at_ms }) => ({
        session,
        at_ms: BigInt(at_ms),
      })),
    })),
  });
}

// The duplicate subset's queries are item titles, kept apart from the lookups' shared queries.parquet.
export function snapshotCard(): DatasetCard {
  return DatasetCard.parse(CARD, '---\n---\n').withSplit(
    'duplicate-queries',
    'queries',
    'duplicate/queries.parquet',
  );
}

// A config of several splits is read by split name, so dev and test name the file the only split named before.
export function withFreshSplits(card: DatasetCard): DatasetCard {
  return withSplits(
    withSplits(card, 'queries.parquet', ['dev', 'test'], {
      path: 'fresh-queries.parquet',
      configs: 2,
    }),
    'duplicate/queries.parquet',
    ['test'],
    { path: 'duplicate/fresh-queries.parquet', configs: 1 },
  );
}

// HfDatasetLayout writes a subset's queries to the file its config names, so queries.parquet keeps its bytes.
export function withSyntheticQueries(
  card: DatasetCard,
  subsets: readonly string[],
): DatasetCard {
  return subsets.reduce(
    (next, subset) =>
      next.withSplit(
        `${subset}-queries`,
        'queries',
        `${subset}/queries.parquet`,
      ),
    card,
  );
}

export function withLookupContext(
  card: DatasetCard,
  queries: readonly string[],
): DatasetCard {
  const lookups = card
    .names()
    .some((config) =>
      [...(card.dataFiles(config)?.values() ?? [])]
        .flat()
        .some((path) => queries.includes(path)),
    );
  if (!lookups) throw new Error(`${CARD} names none of ${queries.join(', ')}.`);
  return card.withSplit('item-history', 'train', ITEM_HISTORY);
}

function withSplits(
  card: DatasetCard,
  file: string,
  splits: readonly string[],
  freshSplit: { readonly path: string; readonly configs: number },
): DatasetCard {
  const configs = card.names().filter((config) => {
    const paths = card.dataFiles(config)?.get('queries');
    return paths?.length === 1 && paths[0] === file;
  });
  if (configs.length !== freshSplit.configs)
    throw new Error(
      `${CARD} names ${file} as the queries split of ${configs.length} configs, not ${freshSplit.configs}.`,
    );
  return configs.reduce(
    (next, config) =>
      [
        ...splits.map((split) => [split, file] as const),
        ['fresh', freshSplit.path] as const,
      ].reduce(
        (withSplit, [split, path]) => withSplit.withSplit(config, split, path),
        next,
      ),
    card,
  );
}
