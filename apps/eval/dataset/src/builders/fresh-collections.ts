import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { DatasetCard } from '@zukhruf/evals/hugging-face';
import { HfDatasetLayout, type TestCollection } from '@zukhruf/evals/ranking';
import { DirFileSystem, TemporaryFiles, readFile } from '@zukhruf/fs';

import { CARD, withFreshSplits } from '../dataset/cards.ts';
import { pairsCollection } from '../dataset/collections.ts';
import { datasetAt } from '../dataset/dataset.ts';
import { publishCommand } from '../dataset/publish.ts';
import { AgentSearches } from '../sources/agent-searches/agent-searches.ts';
import { Backlog, type Pair } from '../sources/backlog.ts';
import { DuplicateNotes } from '../sources/duplicate-notes.ts';

// The snapshot every system was tuned on; the fresh split holds only queries it lacks.
const SEEN = await datasetAt('4960126dcee6d16bf2492d919a293c05cbf2ea01');

const lookups = await new HfDatasetLayout({
  subset: 'search',
  split: 'test',
}).readTopics(SEEN);
const duplicateTopics = await new HfDatasetLayout({
  subset: 'duplicate',
  split: 'test',
}).readTopics(SEEN);
const seen = new Set([
  ...lookups.queries.keys(),
  ...duplicateTopics.queries.keys(),
]);
// A lookup id hashes its answer too, so a seen query text can come back under a new id.
const seenTexts = new Set([
  ...lookups.queries.values(),
  ...duplicateTopics.queries.values(),
]);
const corpus = lookups.corpus;

const items = Backlog.local().items();
const searches = await new AgentSearches(60).pairs(items);
const flags = Object.groupBy(searches.pairs, ({ flag }) => flag);
const subsets = {
  search: fresh(flags.search ?? []),
  similar: fresh(flags.similar ?? []),
  duplicate: fresh(new DuplicateNotes().pairs(items)),
};
console.table(
  Object.fromEntries(
    Object.entries(subsets).map(([subset, { kept, ...dropped }]) => [
      subset,
      { kept: kept.length, ...dropped },
    ]),
  ),
);
console.log(
  `${searches.dropped.size} lookups name an item the backlog lacks; ${searches.unshown.size} picked an item their search did not show, ${searches.sameLine.size} picked it in the search's own command line.`,
);

// Not disposed: the folder outlives the script, to be published from the printed path.
const { path: repo } = await new TemporaryFiles().directory(
  'agent-backlog-search-fresh-',
);
// Fresh queries go to files of their own, so the existing queries files keep their bytes.
await writeFile(
  join(repo, CARD),
  withFreshSplits(
    DatasetCard.parse(CARD, await readFile(SEEN, CARD, 'utf8')),
  ).toString(),
);

for (const subset of ['search', 'similar'] as const)
  await write(
    subset,
    pairsCollection(corpus, subsets[subset].kept, {
      ignoreIdenticalIds: false,
    }),
  );
// A query item filed before the snapshot is in its corpus, so score drops it.
await write(
  'duplicate',
  pairsCollection(corpus, subsets.duplicate.kept, {
    ignoreIdenticalIds: true,
  }),
);

// Publishing must change no existing file of the dataset.
if (
  !(await readFile(new DirFileSystem(repo), 'corpus.jsonl')).equals(
    await readFile(SEEN, 'corpus.jsonl'),
  )
)
  throw new Error(`${repo}/corpus.jsonl is not the snapshot's corpus.jsonl.`);

console.log(`Wrote ${repo}. Publish it as an update of the files it holds:`);
console.log(
  publishCommand({
    kind: 'update',
    folder: repo,
    message: 'The fresh split: queries that no earlier snapshot holds',
  }),
);

function fresh(pairs: readonly Pair[]): {
  readonly kept: readonly Pair[];
  readonly seen: number;
  readonly notInCorpus: number;
} {
  const unseen = pairs.filter(
    ({ queryId, query }) => !seen.has(queryId) && !seenTexts.has(query),
  );
  const kept = unseen.filter(({ answer }) => corpus.has(String(answer)));
  return {
    kept,
    seen: pairs.length - unseen.length,
    notInCorpus: unseen.length - kept.length,
  };
}

async function write(subset: string, testCollection: TestCollection) {
  await new HfDatasetLayout({ subset, split: 'fresh' }).write(
    testCollection,
    repo,
  );
}
