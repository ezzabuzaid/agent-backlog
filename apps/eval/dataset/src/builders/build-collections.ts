import { hash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  HfDatasetLayout,
  MemoryCorpus,
  type TestCollection,
} from '@zukhruf/evals/ranking';
import { TemporaryFiles } from '@zukhruf/fs';

import { CARD, snapshotCard } from '../dataset/cards.ts';
import { pairsCollection } from '../dataset/collections.ts';
import { publishCommand } from '../dataset/publish.ts';
import { AgentSearches } from '../sources/agent-searches/agent-searches.ts';
import { Backlog, type Pair } from '../sources/backlog.ts';
import { DuplicateNotes } from '../sources/duplicate-notes.ts';

const items = Backlog.local().items();
// The text agent-backlog's index searches besides the title.
const corpus = new MemoryCorpus(
  new Map(
    items.map(({ id, title, description, source }) => [
      String(id),
      { title, text: [description, source].filter(Boolean).join('\n') },
    ]),
  ),
);
const duplicates = new DuplicateNotes().pairs(items);
const searches = await new AgentSearches(14).pairs(items);

// Outside the repository, since its files hold private backlog text. Not disposed: the folder
// outlives the script, to be published from the printed path.
const { path: repo } = await new TemporaryFiles().directory(
  'agent-backlog-search-',
);
await writeFile(join(repo, CARD), snapshotCard().toString());

// The picked item came from the list its flag printed, so each flag is a subset of its own.
const flags = Object.groupBy(searches.pairs, ({ flag }) => flag);
for (const subset of ['search', 'similar'] as const) {
  const [dev, test] = halves(flags[subset] ?? []);
  await write(
    subset,
    'dev',
    pairsCollection(corpus, dev, { ignoreIdenticalIds: false }),
  );
  await write(
    subset,
    'test',
    pairsCollection(corpus, test, { ignoreIdenticalIds: false }),
  );
}
// Each duplicate query is an item's title, and the item itself is in the corpus.
await write(
  'duplicate',
  'test',
  pairsCollection(corpus, duplicates, { ignoreIdenticalIds: true }),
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
  `Wrote ${repo}. Publish it as the whole snapshot, then set the revision of src/builders/lookup-context.ts to the commit it prints:`,
);
console.log(
  publishCommand({
    kind: 'snapshot',
    folder: repo,
    message: 'A new snapshot of the backlog',
  }),
);

// Split by the hash of the query id, so it depends on neither the query's text nor any score.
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
