import { settings } from './startup.ts';

import { writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { getHFHubCachePath, uploadFiles } from '@huggingface/hub';
import { TemporaryFiles } from '@zukhruf/fs';
import { HfFileSystem } from '@zukhruf/fs/hugging-face';
import { z } from 'zod';

import { AgentSearches, type SearchContext } from './agent-searches.ts';
import { Backlog } from './backlog.ts';

// node --env-file=.env apps/eval/dataset/src/lookup-context.ts [upload]
// With no step it writes the lookup queries with the context of their search
// and each corpus item's history to a fresh folder in the system's temporary
// folder and prints the counts; upload also uploads them (#8281 screen 2).

const { positionals } = parseArgs({ allowPositionals: true });
const step = positionals[0] ?? 'write';
if (step !== 'write' && step !== 'upload')
  throw new Error(`The step is write or upload, not "${step}".`);

// The fields of a corpus, queries or qrels row that this script reads.
const IdRow = z.object({ _id: z.string() });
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
const HISTORY = 'item-history.jsonl';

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
  join(repo, HISTORY),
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
    const { _id: queryId } = IdRow.parse(JSON.parse(row));
    if (!judged.has(queryId)) return [];
    const context = contexts.get(queryId);
    if (context === undefined) {
      lacking.push(queryId);
      return [row];
    }
    written.push(context);
    // The fields go before the row's closing brace, so every byte of the row
    // stays as it was.
    if (!row.endsWith('}'))
      throw new Error(`A row of ${path} does not end with "}".`);
    return [`${row.slice(0, -1)},${JSON.stringify(context).slice(1)}`];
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
if (step === 'write') process.exit(0);
if (lacking.length > 0)
  throw new Error(
    `${lacking.length} judged lookups have no search in the transcripts: ${lacking.join(', ')}.`,
  );

const upload = await uploadFiles({
  repo: DATASET,
  accessToken: settings.HF_TOKEN,
  files: [...QUERIES, HISTORY].map((path) => ({
    path,
    content: pathToFileURL(join(repo, path)),
  })),
  commitTitle:
    'Lookup queries carry their search time and session, and item-history.jsonl each item history (#8281 screen 2)',
});
if (upload === undefined) throw new Error(`Nothing was uploaded from ${repo}.`);
console.log(
  `Uploaded ${repo} at ${upload.commit.oid}. Pin that commit as the revision of apps/eval/search/src/collections/agent-backlog.ts.`,
);

async function readText(name: string): Promise<string> {
  await using file = await PINNED.open(name);
  return await file.readFile('utf8');
}

async function readRows(name: string): Promise<string[]> {
  return (await readText(name)).split('\n').filter((row) => row !== '');
}
