import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { DatasetCard } from '@zukhruf/evals/hugging-face';
import {
  HfDatasetLayout,
  MemoryCorpus,
  Qrels,
  TestCollection,
} from '@zukhruf/evals/ranking';
import { TemporaryFiles } from '@zukhruf/fs';
import {
  asyncBufferFromFile,
  parquetMetadataAsync,
  parquetReadObjects,
} from 'hyparquet';

import {
  CARD,
  ITEM_HISTORY,
  snapshotCard,
  withFreshSplits,
  withLookupContext,
  withSyntheticQueries,
  writeItemHistory,
} from './cards.ts';

// The configs of the dataset at 4960126, the snapshot fresh-collections.ts
// reads, as a build of parquet files names them.
const SNAPSHOT_4960126 = `---
configs:
- config_name: duplicate-queries
  data_files:
  - split: queries
    path: duplicate/queries.parquet
- config_name: search-corpus
  data_files:
  - split: corpus
    path: corpus.parquet
- config_name: search-queries
  data_files:
  - split: queries
    path: queries.parquet
- config_name: search-qrels
  data_files:
  - split: dev
    path: qrels/search/dev.parquet
  - split: test
    path: qrels/search/test.parquet
- config_name: similar-corpus
  data_files:
  - split: corpus
    path: corpus.parquet
- config_name: similar-queries
  data_files:
  - split: queries
    path: queries.parquet
- config_name: similar-qrels
  data_files:
  - split: dev
    path: qrels/similar/dev.parquet
  - split: test
    path: qrels/similar/test.parquet
- config_name: duplicate-corpus
  data_files:
  - split: corpus
    path: corpus.parquet
- config_name: duplicate-qrels
  data_files:
  - split: test
    path: qrels/duplicate/test.parquet
---
`;

function collection(query: string, answer: string): TestCollection {
  return new TestCollection({
    ignoreIdenticalIds: false,
    corpus: new MemoryCorpus(
      new Map([
        ['1', { title: 'One', text: 'the first item' }],
        ['2', { title: 'Two', text: 'the second item' }],
      ]),
    ),
    queries: new Map([[query, `the text of ${query}`]]),
    qrels: new Qrels(new Map([[query, new Map([[answer, 1]])]])),
  });
}

async function cardIn(folder: string): Promise<DatasetCard> {
  return DatasetCard.parse(CARD, await readFile(join(folder, CARD), 'utf8'));
}

async function parquetRows(path: string): Promise<Record<string, unknown>[]> {
  return parquetReadObjects({ file: await asyncBufferFromFile(path) });
}

test('a new snapshot names duplicate queries in a parquet file of their own', async () => {
  await using folder = await new TemporaryFiles().directory('cards-snapshot-');
  await writeFile(join(folder.path, CARD), snapshotCard().toString());

  await new HfDatasetLayout({ subset: 'search', split: 'dev' }).write(
    collection('lookup-a', '1'),
    folder.path,
  );
  await new HfDatasetLayout({ subset: 'duplicate', split: 'test' }).write(
    collection('2', '1'),
    folder.path,
  );

  const card = await cardIn(folder.path);
  assert.deepEqual(card.names().toSorted(), [
    'duplicate-corpus',
    'duplicate-qrels',
    'duplicate-queries',
    'search-corpus',
    'search-qrels',
    'search-queries',
  ]);
  assert.deepEqual(
    card.dataFiles('duplicate-queries'),
    new Map([['queries', ['duplicate/queries.parquet']]]),
  );
  assert.deepEqual(
    await parquetRows(join(folder.path, 'duplicate/queries.parquet')),
    [{ _id: '2', text: 'the text of 2' }],
  );
});

test('the fresh splits name the shared queries files under dev and test and the fresh files under fresh', async () => {
  await using folder = await new TemporaryFiles().directory('cards-fresh-');
  await writeFile(
    join(folder.path, CARD),
    withFreshSplits(DatasetCard.parse(CARD, SNAPSHOT_4960126)).toString(),
  );

  for (const subset of ['search', 'similar', 'duplicate'])
    await new HfDatasetLayout({ subset, split: 'fresh' }).write(
      collection(`${subset}-fresh`, '1'),
      folder.path,
    );

  const card = await cardIn(folder.path);
  const lookupFiles = new Map([
    ['queries', ['queries.parquet']],
    ['dev', ['queries.parquet']],
    ['test', ['queries.parquet']],
    ['fresh', ['fresh-queries.parquet']],
  ]);
  assert.deepEqual(card.dataFiles('search-queries'), lookupFiles);
  assert.deepEqual(card.dataFiles('similar-queries'), lookupFiles);
  assert.deepEqual(
    card.dataFiles('duplicate-queries'),
    new Map([
      ['queries', ['duplicate/queries.parquet']],
      ['test', ['duplicate/queries.parquet']],
      ['fresh', ['duplicate/fresh-queries.parquet']],
    ]),
  );
  assert.deepEqual(
    await parquetRows(join(folder.path, 'fresh-queries.parquet')),
    [
      { _id: 'search-fresh', text: 'the text of search-fresh' },
      { _id: 'similar-fresh', text: 'the text of similar-fresh' },
    ],
  );
});

test('the fresh splits refuse a card whose shared queries file is not named by two configs', () => {
  const card = DatasetCard.parse(CARD, '---\n---\n')
    .withSplit('search-queries', 'queries', 'queries.parquet')
    .withSplit('duplicate-queries', 'queries', 'duplicate/queries.parquet');

  assert.throws(() => withFreshSplits(card), /queries split of 1 configs/);
});

test('each synthetic subset gets a queries file of its own', async () => {
  await using folder = await new TemporaryFiles().directory('cards-synthetic-');
  await writeFile(
    join(folder.path, CARD),
    withSyntheticQueries(DatasetCard.parse(CARD, SNAPSHOT_4960126), [
      'similar-synthetic',
      'duplicate-synthetic',
    ]).toString(),
  );

  for (const subset of ['similar-synthetic', 'duplicate-synthetic'])
    await new HfDatasetLayout({ subset, split: 'test' }).write(
      collection(`synthetic-${subset}-1`, '1'),
      folder.path,
    );

  const card = await cardIn(folder.path);
  assert.deepEqual(
    card.dataFiles('similar-synthetic-queries'),
    new Map([['queries', ['similar-synthetic/queries.parquet']]]),
  );
  assert.deepEqual(
    card.dataFiles('duplicate-synthetic-queries'),
    new Map([['queries', ['duplicate-synthetic/queries.parquet']]]),
  );
  await assert.rejects(readFile(join(folder.path, 'queries.parquet')), {
    code: 'ENOENT',
  });
});

test('the lookup context names item-history as a config of its own', async () => {
  await using folder = await new TemporaryFiles().directory('cards-lookup-');
  await writeFile(join(folder.path, CARD), snapshotCard().toString());
  await new HfDatasetLayout({ subset: 'search', split: 'test' }).write(
    collection('lookup-search', '1'),
    folder.path,
  );

  const card = withLookupContext(await cardIn(folder.path), [
    'queries.parquet',
    'fresh-queries.parquet',
  ]);

  assert.deepEqual(
    card.dataFiles('item-history'),
    new Map([['train', [ITEM_HISTORY]]]),
  );
});

test('the item history is parquet whose schema types each column, an empty events list too', async () => {
  await using folder = await new TemporaryFiles().directory('cards-history-');

  await writeItemHistory(folder.path, [
    {
      id: '1',
      createdAtMs: 1_765_000_000_000,
      events: [
        { session: 's1', at_ms: 1_765_000_000_001 },
        { session: 's2', at_ms: 1_765_000_000_002 },
      ],
    },
    { id: '2', createdAtMs: 1_765_000_000_003, events: [] },
  ]);

  const path = join(folder.path, ITEM_HISTORY);
  const { schema } = await parquetMetadataAsync(
    await asyncBufferFromFile(path),
  );
  assert.deepEqual(
    schema.map(({ name, type, repetition_type, converted_type }) => ({
      name,
      type,
      repetition_type,
      converted_type,
    })),
    [
      {
        name: 'root',
        type: undefined,
        repetition_type: undefined,
        converted_type: undefined,
      },
      {
        name: '_id',
        type: 'BYTE_ARRAY',
        repetition_type: 'REQUIRED',
        converted_type: 'UTF8',
      },
      {
        name: 'created_at_ms',
        type: 'INT64',
        repetition_type: 'REQUIRED',
        converted_type: undefined,
      },
      {
        name: 'events',
        type: undefined,
        repetition_type: 'REQUIRED',
        converted_type: 'LIST',
      },
      {
        name: 'list',
        type: undefined,
        repetition_type: 'REPEATED',
        converted_type: undefined,
      },
      {
        name: 'element',
        type: undefined,
        repetition_type: 'REQUIRED',
        converted_type: undefined,
      },
      {
        name: 'session',
        type: 'BYTE_ARRAY',
        repetition_type: 'REQUIRED',
        converted_type: 'UTF8',
      },
      {
        name: 'at_ms',
        type: 'INT64',
        repetition_type: 'REQUIRED',
        converted_type: undefined,
      },
    ],
  );
  assert.deepEqual(await parquetRows(path), [
    {
      _id: '1',
      created_at_ms: 1_765_000_000_000n,
      events: [
        { session: 's1', at_ms: 1_765_000_000_001n },
        { session: 's2', at_ms: 1_765_000_000_002n },
      ],
    },
    { _id: '2', created_at_ms: 1_765_000_000_003n, events: [] },
  ]);
});

test('the lookup context refuses a card that names none of the queries files', () => {
  const card = DatasetCard.parse(CARD, '---\n---\n').withSplit(
    'duplicate-queries',
    'queries',
    'duplicate/queries.parquet',
  );

  assert.throws(
    () => withLookupContext(card, ['queries.jsonl']),
    /names none of queries.jsonl/,
  );
});
