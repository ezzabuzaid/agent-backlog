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
  CARD,
  ITEM_HISTORY,
  snapshotCard,
  withFreshSplits,
  withLookupContext,
  withSyntheticQueries,
} from './cards.ts';

// The card of the dataset at 4960126, the snapshot fresh-collections.ts reads.
const SNAPSHOT_4960126 = `---
configs:
- config_name: duplicate-queries
  data_files:
  - split: queries
    path: duplicate/queries.jsonl
- config_name: search-corpus
  data_files:
  - split: corpus
    path: corpus.jsonl
- config_name: search-queries
  data_files:
  - split: queries
    path: queries.jsonl
- config_name: search-qrels
  data_files:
  - split: dev
    path: qrels/search/dev.jsonl
  - split: test
    path: qrels/search/test.jsonl
- config_name: similar-corpus
  data_files:
  - split: corpus
    path: corpus.jsonl
- config_name: similar-queries
  data_files:
  - split: queries
    path: queries.jsonl
- config_name: similar-qrels
  data_files:
  - split: dev
    path: qrels/similar/dev.jsonl
  - split: test
    path: qrels/similar/test.jsonl
- config_name: duplicate-corpus
  data_files:
  - split: corpus
    path: corpus.jsonl
- config_name: duplicate-qrels
  data_files:
  - split: test
    path: qrels/duplicate/test.jsonl
---
`;

const TEXT = new Map([
  ['_id', { dtype: 'string' }],
  ['text', { dtype: 'string' }],
]);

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

test('a new snapshot declares the features of every config it names, duplicate queries in a file of their own', async () => {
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
    card.names().filter((config) => card.features(config) === undefined),
    [],
  );
  assert.deepEqual(
    card.dataFiles('duplicate-queries'),
    new Map([['queries', ['duplicate/queries.jsonl']]]),
  );
  assert.deepEqual(card.features('duplicate-queries'), TEXT);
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
    ['queries', ['queries.jsonl']],
    ['dev', ['queries.jsonl']],
    ['test', ['queries.jsonl']],
    ['fresh', ['fresh-queries.jsonl']],
  ]);
  assert.deepEqual(card.dataFiles('search-queries'), lookupFiles);
  assert.deepEqual(card.dataFiles('similar-queries'), lookupFiles);
  assert.deepEqual(
    card.dataFiles('duplicate-queries'),
    new Map([
      ['queries', ['duplicate/queries.jsonl']],
      ['test', ['duplicate/queries.jsonl']],
      ['fresh', ['duplicate/fresh-queries.jsonl']],
    ]),
  );
  assert.deepEqual(
    card.names().filter((config) => card.features(config) === undefined),
    [],
  );
  assert.match(
    await readFile(join(folder.path, 'fresh-queries.jsonl'), 'utf8'),
    /"_id":"search-fresh"/,
  );
});

test('the fresh splits refuse a card whose shared queries file is not named by two configs', () => {
  const card = DatasetCard.parse(CARD, '---\n---\n')
    .withSplit('search-queries', 'queries', 'queries.jsonl')
    .withSplit('duplicate-queries', 'queries', 'duplicate/queries.jsonl');

  assert.throws(() => withFreshSplits(card), /queries split of 1 configs/);
});

test('each synthetic subset gets a queries file and features of its own', async () => {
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
    new Map([['queries', ['similar-synthetic/queries.jsonl']]]),
  );
  assert.deepEqual(
    card.dataFiles('duplicate-synthetic-queries'),
    new Map([['queries', ['duplicate-synthetic/queries.jsonl']]]),
  );
  assert.deepEqual(
    card
      .names()
      .filter(
        (config) =>
          config.includes('-synthetic-') && card.features(config) === undefined,
      ),
    [],
  );
  await assert.rejects(readFile(join(folder.path, 'queries.jsonl')), {
    code: 'ENOENT',
  });
});

test('the lookup context declares the lookup columns of the queries configs and item-history as a config', async () => {
  await using folder = await new TemporaryFiles().directory('cards-lookup-');
  await writeFile(join(folder.path, CARD), snapshotCard().toString());
  for (const subset of ['search', 'similar'])
    await new HfDatasetLayout({ subset, split: 'test' }).write(
      collection(`lookup-${subset}`, '1'),
      folder.path,
    );
  await new HfDatasetLayout({ subset: 'duplicate', split: 'test' }).write(
    collection('2', '1'),
    folder.path,
  );

  const card = withLookupContext(await cardIn(folder.path), [
    'queries.jsonl',
    'fresh-queries.jsonl',
  ]);

  const lookup = new Map([
    ['_id', { dtype: 'string' }],
    ['text', { dtype: 'string' }],
    ['at', { dtype: 'string' }],
    ['session', { dtype: 'string' }],
  ]);
  assert.deepEqual(card.features('search-queries'), lookup);
  assert.deepEqual(card.features('similar-queries'), lookup);
  assert.deepEqual(card.features('duplicate-queries'), TEXT);
  assert.deepEqual(
    card.dataFiles('item-history'),
    new Map([['train', [ITEM_HISTORY]]]),
  );
  assert.deepEqual(
    card.features('item-history'),
    new Map([
      ['_id', { dtype: 'string' }],
      ['created_at_ms', { dtype: 'int64' }],
      [
        'events',
        {
          list: {
            struct: new Map([
              ['session', { dtype: 'string' }],
              ['at_ms', { dtype: 'int64' }],
            ]),
          },
        },
      ],
    ]),
  );
  assert.deepEqual(
    card.names().filter((config) => card.features(config) === undefined),
    [],
  );
});

test('the lookup context refuses a card that names none of the queries files', () => {
  const card = DatasetCard.parse(CARD, '---\n---\n').withSplit(
    'duplicate-queries',
    'queries',
    'duplicate/queries.jsonl',
  );

  assert.throws(
    () => withLookupContext(card, ['queries.jsonl']),
    /names none of queries.jsonl/,
  );
});
