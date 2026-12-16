import { hash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { HfDatasetLayout, Qrels, TestCollection } from '@zukhruf/evals/ranking';
import { TemporaryFiles } from '@zukhruf/fs';

import { AgentSearches } from './agent-searches.ts';
import { Backlog, type Pair } from './backlog.ts';
import { CARD, snapshotCard } from './cards.ts';
import { DuplicateNotes } from './duplicate-notes.ts';

const items = new Backlog(
  join(homedir(), '.agent-backlog', 'backlog.sqlite'),
).items();
// The text that agent-backlog's index searches with the title: the
// description and the source, each one when it is not empty, one per line.
const corpus = new Map(
  items.map(({ id, title, description, source }) => [
    String(id),
    { title, text: [description, source].filter(Boolean).join('\n') },
  ]),
);
const duplicates = new DuplicateNotes().pairs(items);
const searches = await new AgentSearches(14).pairs(items);

// A write adds the rows that the shared files lack and changes none, so each
// build writes a fresh folder, outside the repository: its files hold the
// private text of every backlog.
// Not disposed: the folder outlives the script, so its files can be read at the
// path that the script prints last.
const { path: repo } = await new TemporaryFiles().directory(
  'agent-backlog-search-',
);
await writeFile(join(repo, CARD), snapshotCard().toString());

// The item an agent opened came from the list of the command it ran, so each
// flag is a subset of its own.
const flags = Object.groupBy(searches.pairs, ({ flag }) => flag);
for (const subset of ['search', 'similar'] as const) {
  const [dev, test] = halves(flags[subset] ?? []);
  await write(subset, 'dev', collection(dev, { ignoreIdenticalIds: false }));
  await write(subset, 'test', collection(test, { ignoreIdenticalIds: false }));
}
// Each duplicate query is an item's title, and the item is in the corpus.
await write(
  'duplicate',
  'test',
  collection(duplicates, { ignoreIdenticalIds: true }),
);

console.table({
  corpus: corpus.size,
  duplicate: duplicates.length,
  'lookup (search)': flags.search?.length ?? 0,
  'lookup (similar)': flags.similar?.length ?? 0,
  'lookup dropped': searches.dropped.size,
  'lookup unshown': searches.unshown.size,
  'lookup same line': searches.sameLine.size,
});

console.log(
  `Wrote ${repo}. Publish it as the whole snapshot, then set the revision of src/lookup-context.ts to the commit it prints:`,
);
console.log(
  `npx nx run eval-dataset:publish-snapshot --folder=${repo} --message="A new snapshot of the backlog"`,
);

// The pairs sorted by the sha256 of each query id, the first half (rounded
// up) dev and the rest test, so the halves are equal and the split depends on
// neither the query's text nor any score. Dev picks a system and test
// confirms it once, as PyTerrier tunes on train topics and reports on test
// topics.
function halves(
  pairs: readonly Pair[],
): [dev: readonly Pair[], test: readonly Pair[]] {
  const byHash = pairs
    .map((pair) => ({ pair, key: hash('sha256', pair.queryId) }))
    .toSorted((a, b) => (a.key < b.key ? -1 : 1))
    .map(({ pair }) => pair);
  const dev = Math.ceil(byHash.length / 2);
  return [byHash.slice(0, dev), byHash.slice(dev)];
}

async function write(
  subset: string,
  split: string,
  testCollection: TestCollection,
): Promise<void> {
  await new HfDatasetLayout({ subset, split }).write(testCollection, repo);
}

function collection(
  pairs: readonly Pair[],
  { ignoreIdenticalIds }: { readonly ignoreIdenticalIds: boolean },
): TestCollection {
  return new TestCollection({
    ignoreIdenticalIds,
    corpus,
    queries: new Map(pairs.map(({ queryId, query }) => [queryId, query])),
    qrels: new Qrels(
      new Map(
        pairs.map(({ queryId, answer }) => [
          queryId,
          new Map([[String(answer), 1]]),
        ]),
      ),
    ),
  });
}
