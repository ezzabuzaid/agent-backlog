import assert from 'node:assert/strict';
import test from 'node:test';

import { MemoryCorpus, Topics } from '@capricious/collections';
import { TemporaryFiles } from '@zukhruf/fs';
import {
  MemoryExactSearch,
  SqliteEmbeddingRetriever,
  SqlitePassageStore,
  SqlitePassageVectors,
} from '@zukhruf/retrieval/sqlite';

import {
  standInIndexes,
  watchJoins,
} from '../src/testing/collection-indexes.ts';

test('a search by meaning finds the document when its index joined a build by words', async () => {
  await using folder = await new TemporaryFiles().directory('index-');
  const indexes = standInIndexes(folder.path);
  const reading: PromiseWithResolvers<void> = Promise.withResolvers();
  const joined: PromiseWithResolvers<void> = Promise.withResolvers();
  using _watch = watchJoins(joined.resolve);
  class HeldCorpus extends MemoryCorpus {
    override async *[Symbol.asyncIterator]() {
      reading.resolve();
      await joined.promise;
      yield* super[Symbol.asyncIterator]();
    }
  }
  const collection = new Topics({
    corpus: new HeldCorpus(
      new Map([['kettle', { title: 'Kettle', text: 'boils water' }]]),
    ),
    queries: new Map([['hot', 'something hot']]),
    ignoreIdenticalIds: false,
  });
  await using scope = new AsyncDisposableStack();

  const words = indexes.words(collection, scope, 'draft');
  await reading.promise;
  const [{ database, contract, model }] = await Promise.all([
    indexes.vectors(collection, scope, 'draft'),
    words,
  ]);
  const store = new SqlitePassageStore({
    database,
    passages: contract.passages,
    metadata: (columns) => columns,
  });
  const meaning = new SqliteEmbeddingRetriever({
    search: new MemoryExactSearch(
      new SqlitePassageVectors({ store, table: contract.vectors }),
    ),
    model,
  });
  const { passages } = await meaning.retrieve('something hot', { topK: 10 });

  assert.deepEqual(
    passages.map(({ passage }) => passage.source),
    ['kettle'],
  );
});
