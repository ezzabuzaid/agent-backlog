import { settings } from './startup.ts';

import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { getHFHubCachePath, uploadFiles } from '@huggingface/hub';
import { TemporaryFiles } from '@zukhruf/fs';
import { HfFileSystem } from '@zukhruf/fs/hugging-face';
import { z } from 'zod';

import { AgentSearches } from './agent-searches.ts';
import { Backlog } from './backlog.ts';

// node --env-file=.env apps/eval/dataset/src/shown-lookups.ts [upload]
// With no step it writes the filtered qrels to a fresh folder in the system's
// temporary folder and prints the counts; upload also uploads them.

const { positionals } = parseArgs({ allowPositionals: true });
const step = positionals[0] ?? 'write';
if (step !== 'write' && step !== 'upload')
  throw new Error(`The step is write or upload, not "${step}".`);

// The field of a qrels row that this script reads.
const QrelsRow = z.object({ 'query-id': z.string() });

const DATASET = {
  type: 'dataset',
  name: 'ezzabuzaid/agent-backlog-search',
} as const;

// The revision whose lookup qrels this script filters. The search root,
// apps/eval/search/src/collections/agent-backlog.ts, pins its own revision.
const LOOKUP_QRELS = new HfFileSystem({
  repo: DATASET,
  revision: 'fa8776b566c35e8dd624d96b5cab0aa60e77d358',
  cacheDir: getHFHubCachePath(),
  accessToken: settings.HF_TOKEN,
});

// Each split is filtered in place, not built again: the dev/test boundary is a
// position in a sorted list, so a new build would move test queries to dev.
const FILES = ['search', 'similar'].flatMap((subset) =>
  ['dev', 'test', 'fresh'].map((split) => `qrels/${subset}/${split}.jsonl`),
);

const items = new Backlog(
  join(homedir(), '.agent-backlog', 'backlog.sqlite'),
).items();
// 60 days reach back past the first query of every split.
const searches = await new AgentSearches(60).pairs(items);
const shown = new Set(searches.pairs.map(({ queryId }) => queryId));
// Why a row fails the rule; a row of no rebuilt lookup is unverified: its
// transcript is gone or unreadable, so nothing shows that its search showed it.
function why(queryId: string) {
  if (shown.has(queryId)) return 'kept';
  if (searches.unshown.has(queryId)) return 'unshown';
  if (searches.sameLine.has(queryId)) return 'sameLine';
  if (searches.dropped.has(queryId)) return 'dropped';
  return 'unverified';
}

// Not disposed: the folder outlives the script, so its files can be read at the
// path that the script prints last.
const { path: repo } = await new TemporaryFiles().directory(
  'agent-backlog-search-shown-',
);
const counts: Record<string, Record<string, number>> = {};
for (const path of FILES) {
  const text = await readText(path);
  const lines = text.split('\n');
  // The file's last line break leaves an empty last entry that is no row.
  const trailing = lines.at(-1) === '';
  const rows = trailing ? lines.slice(0, -1) : lines;
  const grouped = Object.groupBy(rows, (line) => {
    const { 'query-id': queryId } = QrelsRow.parse(JSON.parse(line));
    return why(queryId);
  });
  const kept = grouped.kept ?? [];
  await mkdir(dirname(join(repo, path)), { recursive: true });
  await writeFile(
    join(repo, path),
    kept.join('\n') + (trailing && kept.length > 0 ? '\n' : ''),
  );
  counts[path] = {
    before: rows.length,
    ...Object.fromEntries(
      (['kept', 'unshown', 'sameLine', 'dropped', 'unverified'] as const).map(
        (reason) => [reason, grouped[reason]?.length ?? 0],
      ),
    ),
  };
}
console.table(counts);
console.log(
  `Of every rebuilt lookup, ${searches.unshown.size} picked an item their search did not show, ${searches.sameLine.size} picked it in the search's own command line and ${searches.dropped.size} name an item the backlog lacks.`,
);
console.log(`Wrote ${repo}.`);
if (step === 'write') process.exit(0);

const upload = await uploadFiles({
  repo: DATASET,
  accessToken: settings.HF_TOKEN,
  files: FILES.map((path) => ({
    path,
    content: pathToFileURL(join(repo, path)),
  })),
  commitTitle: 'Lookups keep only items the search showed (#8281)',
});
if (upload === undefined) throw new Error(`Nothing was uploaded from ${repo}.`);
console.log(
  `Uploaded ${repo} at ${upload.commit.oid}. Pin that commit as the revision of apps/eval/search/src/collections/agent-backlog.ts.`,
);

async function readText(name: string): Promise<string> {
  await using file = await LOOKUP_QRELS.open(name);
  return await file.readFile('utf8');
}
