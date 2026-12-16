import { readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { getHFHubCachePath, uploadFiles } from '@huggingface/hub';
import { HfDatasetLayout, Qrels, TestCollection } from '@zukhruf/evals/ranking';
import { TemporaryFiles } from '@zukhruf/fs';
import { HfFileSystem } from '@zukhruf/fs/hugging-face';

import { settings } from '../startup.ts';
import { AgentSearches } from './agent-searches.ts';
import { Backlog, type Pair } from './backlog.ts';
import { DuplicateNotes } from './duplicate-notes.ts';

const DATASET = {
  type: 'dataset',
  name: 'ezzabuzaid/agent-backlog-search',
} as const;

// The snapshot whose queries every system has been tuned and compared on.
// The fresh split holds only queries it lacks, over its corpus, and adds
// files to the dataset without changing one of its files but the card.
const SEEN = new HfFileSystem({
  repo: DATASET,
  revision: '4960126dcee6d16bf2492d919a293c05cbf2ea01',
  cacheDir: getHFHubCachePath(),
  accessToken: settings.HF_TOKEN,
});

// The fresh queries go to files of their own, so queries.jsonl and
// duplicate/queries.jsonl keep their bytes.
const FRESH_QUERIES = {
  lookups: 'fresh-queries.jsonl',
  duplicate: 'duplicate/fresh-queries.jsonl',
} as const;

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
// A lookup id hashes its query and its answer, so a new answer gives a new id
// for a query text that systems were already scored on; a fresh query is new
// by its text too.
const seenTexts = new Set([
  ...lookups.queries.values(),
  ...duplicateTopics.queries.values(),
]);
const corpus = lookups.corpus;

const items = new Backlog(
  join(homedir(), '.agent-backlog', 'backlog.sqlite'),
).items();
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

// The card of the snapshot, with a split of each subset's queries config for
// each split: a config of several splits is read by the split's name, so dev
// and test name the shared files that the only split named before.
// Not disposed: the folder outlives the script, so its files can be read at the
// path that the script prints last.
const { path: repo } = await new TemporaryFiles().directory(
  'agent-backlog-search-fresh-',
);
let card = await readText('README.md');
card = withSplits(card, 'queries.jsonl', ['dev', 'test'], {
  path: FRESH_QUERIES.lookups,
  configs: 2,
});
card = withSplits(card, 'duplicate/queries.jsonl', ['test'], {
  path: FRESH_QUERIES.duplicate,
  configs: 1,
});
await writeFile(join(repo, 'README.md'), card);

for (const subset of ['search', 'similar'] as const)
  await write(
    subset,
    collection(subsets[subset].kept, { ignoreIdenticalIds: false }),
  );
// Each duplicate query is an item's title; an item filed after the snapshot
// is not in its corpus, and one filed before it is, so score drops it.
await write(
  'duplicate',
  collection(subsets.duplicate.kept, { ignoreIdenticalIds: true }),
);

// Every fresh answer is a document of the snapshot, so the corpus that the
// writes give back is the snapshot's to the byte, and it is not uploaded.
if (
  !(await readFile(join(repo, 'corpus.jsonl'))).equals(
    await readBytes('corpus.jsonl'),
  )
)
  throw new Error(`${repo}/corpus.jsonl is not the snapshot's corpus.jsonl.`);

const upload = await uploadFiles({
  repo: DATASET,
  accessToken: settings.HF_TOKEN,
  files: [
    'README.md',
    FRESH_QUERIES.lookups,
    FRESH_QUERIES.duplicate,
    ...Object.keys(subsets).map((subset) => `qrels/${subset}/fresh.jsonl`),
  ].map((path) => ({ path, content: pathToFileURL(join(repo, path)) })),
  commitTitle: 'The fresh split: queries that no earlier snapshot holds',
});
if (upload === undefined) throw new Error(`Nothing was uploaded from ${repo}.`);
console.log(`Uploaded ${repo} to ${DATASET.name} at ${upload.commit.oid}.`);

// The pairs whose query, by id and by text, the snapshot lacks and whose
// answer its corpus holds.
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

// The card with the splits added after the `queries` split that names the
// file, in each of the configs that name it.
function withSplits(
  text: string,
  file: string,
  splits: readonly string[],
  freshSplit: { readonly path: string; readonly configs: number },
): string {
  const entry = (split: string, path: string): string =>
    `  - split: ${split}\n    path: ${path}\n`;
  const only = entry('queries', file);
  const found = text.split(only).length - 1;
  if (found !== freshSplit.configs)
    throw new Error(
      `README.md names ${file} as the queries split of ${found} configs, not ${freshSplit.configs}.`,
    );
  return text.replaceAll(
    only,
    [
      only,
      ...splits.map((split) => entry(split, file)),
      entry('fresh', freshSplit.path),
    ].join(''),
  );
}

async function write(subset: string, testCollection: TestCollection) {
  await new HfDatasetLayout({ subset, split: 'fresh' }).write(
    testCollection,
    repo,
  );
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

async function readText(name: string): Promise<string> {
  await using file = await SEEN.open(name);
  return await file.readFile('utf8');
}

async function readBytes(name: string): Promise<Buffer> {
  await using file = await SEEN.open(name);
  return await file.readFile();
}
