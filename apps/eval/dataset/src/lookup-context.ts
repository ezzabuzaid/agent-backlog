import { settings } from './startup.ts';

import { writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { getHFHubCachePath } from '@huggingface/hub';
import { DatasetCard } from '@zukhruf/evals/hugging-face';
import { TemporaryFiles } from '@zukhruf/fs';
import { HfFileSystem } from '@zukhruf/fs/hugging-face';
import { z } from 'zod';

import { AgentSearches, type SearchContext } from './agent-searches.ts';
import { Backlog } from './backlog.ts';
import { CARD, ITEM_HISTORY, withLookupContext } from './cards.ts';

// node --env-file=.env apps/eval/dataset/src/lookup-context.ts
// It writes the lookup queries with the context of their search, each corpus
// item's history and the card that declares their columns to a fresh folder in
// the system's temporary folder and prints the counts (#8281 screen 2).

// The fields of a corpus or queries row that this script reads; a queries row
// keeps every other field.
const IdRow = z.looseObject({ _id: z.string() });
const QrelsRow = z.object({ 'query-id': z.string() });

const DATASET = {
  type: 'dataset',
  name: 'ezzabuzaid/agent-backlog-search',
} as const;

// The revision whose lookup qrels hold only the pairs whose search showed the
// item. The search root, apps/eval/search/src/collections/agent-backlog.ts,
// pins its own revision.
const PINNED = new HfFileSystem({
  repo: DATASET,
  revision: '2af7205b0a44aa9f0f623ea859b647e454e1df11',
  cacheDir: getHFHubCachePath(),
  accessToken: settings.HF_TOKEN,
});

const QUERIES = ['queries.jsonl', 'fresh-queries.jsonl'];
const QRELS = ['search', 'similar'].flatMap((subset) =>
  ['dev', 'test', 'fresh'].map((split) => `qrels/${subset}/${split}.jsonl`),
);

const BACKLOG = join(homedir(), '.agent-backlog', 'backlog.sqlite');

// The history comes first: it reads no transcript, so a corpus item that the
// backlog lacks stops the recipe before the long read.
const backlog = new Backlog(BACKLOG);
const { items: histories, firstEvent } = backlog.itemHistory();
if (firstEvent === null) throw new Error('The backlog has no item event.');
const corpus = (await readRows('corpus.jsonl')).map((row) => {
  const { _id: id } = IdRow.parse(JSON.parse(row));
  const item = histories.get(Number(id));
  if (item === undefined)
    throw new Error(`The corpus item ${id} is not in the backlog.`);
  return { id, ...item };
});

const judged = new Set(
  (await Promise.all(QRELS.map(readRows))).flatMap((rows) =>
    rows.map((row) => {
      const { 'query-id': queryId } = QrelsRow.parse(JSON.parse(row));
      return queryId;
    }),
  ),
);

// 60 days reach back past the first query of every split.
const searches = await new AgentSearches(60).pairs(backlog.items());
const contexts = new Map<string, SearchContext>(
  searches.pairs.map(({ queryId, at, session }) => [queryId, { at, session }]),
);

// Each corpus item's history, in the corpus order, so a system can take its
// signals as of a query's time T (apps/eval/search/src/search/item-history.ts).
const history = corpus.map(({ id, createdAtMs, events }) => ({
  _id: id,
  created_at_ms: createdAtMs,
  events,
}));

// Not disposed: the folder outlives the script, so its files can be read at the
// path that the script prints last.
const { path: repo } = await new TemporaryFiles().directory(
  'agent-backlog-search-context-',
);
await writeFile(
  join(repo, CARD),
  withLookupContext(
    DatasetCard.parse(CARD, await readText(CARD)),
    QUERIES,
  ).toString(),
);
await writeFile(
  join(repo, ITEM_HISTORY),
  history.map((row) => JSON.stringify(row)).join('\n') + '\n',
);
const written: SearchContext[] = [];
const lacking: string[] = [];
for (const path of QUERIES) {
  const text = await readText(path);
  const lines = text.split('\n');
  // The file's last line break leaves an empty last entry that is no row.
  const trailing = lines.at(-1) === '';
  // Only the judged rows: the layout parses every row of the file with the
  // lookup's QueryFormat, and an unjudged row is a pick the shown filter
  // dropped, whose search no context is written for.
  const rows = (trailing ? lines.slice(0, -1) : lines).flatMap((row) => {
    const fields = IdRow.parse(JSON.parse(row));
    const { _id: queryId } = fields;
    if (!judged.has(queryId)) return [];
    const context = contexts.get(queryId);
    if (context === undefined) {
      lacking.push(queryId);
      return [row];
    }
    written.push(context);
    // The row was written by JSON.stringify, so it gives back every byte of
    // the row with the context's fields after them.
    return [JSON.stringify({ ...fields, ...context })];
  });
  await writeFile(join(repo, path), rows.join('\n') + (trailing ? '\n' : ''));
}
const afterFirstEvent = written.filter(
  ({ at }) => Date.parse(at) > firstEvent,
).length;
console.table({
  'judged lookups': judged.size,
  'lookups with context': written.length,
  'judged lookups with no search': lacking.length,
  'lookups after the first item event': afterFirstEvent,
  'corpus items': corpus.length,
  'items with events': history.filter(({ events }) => events.length > 0).length,
});
console.log(
  `The first item event is at ${new Date(firstEvent).toISOString()}; ${((100 * afterFirstEvent) / written.length).toFixed(1)}% of the lookups with context ran after it.`,
);
console.log(`Wrote ${repo}.`);
if (lacking.length > 0)
  throw new Error(
    `${lacking.length} judged lookups have no search in the transcripts: ${lacking.join(', ')}.`,
  );
console.log(
  'Publish it as an update of the files it holds, then pin the commit it prints as the revision of apps/eval/search/src/collections/agent-backlog.ts:',
);
console.log(
  `npx nx run eval-dataset:publish-update --folder=${repo} --message="Lookup queries carry their search time and session, and item-history.jsonl each item history (#8281 screen 2)"`,
);

async function readText(name: string): Promise<string> {
  await using file = await PINNED.open(name);
  return await file.readFile('utf8');
}

async function readRows(name: string): Promise<string[]> {
  return (await readText(name)).split('\n').filter((row) => row !== '');
}
