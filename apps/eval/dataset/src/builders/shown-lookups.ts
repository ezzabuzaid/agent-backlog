import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { TemporaryFiles, readFile } from '@zukhruf/fs';
import { z } from 'zod';

import { datasetAt } from '../dataset/dataset.ts';
import { publishCommand } from '../dataset/publish.ts';
import { AgentSearches } from '../sources/agent-searches/agent-searches.ts';
import { Backlog } from '../sources/backlog.ts';

// node --env-file=.env apps/eval/dataset/src/builders/shown-lookups.ts

const QrelsRow = z.object({ 'query-id': z.string() });

const LOOKUP_QRELS = await datasetAt(
  'fa8776b566c35e8dd624d96b5cab0aa60e77d358',
);

// Filtered in place, not rebuilt: a new build would move test queries to dev.
const FILES = ['search', 'similar'].flatMap((subset) =>
  ['dev', 'test', 'fresh'].map((split) => `qrels/${subset}/${split}.jsonl`),
);

const items = Backlog.local().items();
// 60 days reach back past the first query of every split.
const searches = await new AgentSearches(60).pairs(items);
const shown = new Set(searches.pairs.map(({ queryId }) => queryId));
// A row of no rebuilt lookup is unverified: its transcript is gone or unreadable.
function why(queryId: string) {
  if (shown.has(queryId)) return 'kept';
  if (searches.unshown.has(queryId)) return 'unshown';
  if (searches.sameLine.has(queryId)) return 'sameLine';
  if (searches.dropped.has(queryId)) return 'dropped';
  return 'unverified';
}

// Not disposed: the folder outlives the script, to be published from the printed path.
const { path: repo } = await new TemporaryFiles().directory(
  'agent-backlog-search-shown-',
);
const counts: Record<string, Record<string, number>> = {};
for (const path of FILES) {
  const text = await readFile(LOOKUP_QRELS, path, 'utf8');
  const lines = text.split('\n');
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
console.log(`Wrote ${repo}. Publish it as an update of the files it holds:`);
console.log(
  publishCommand({
    kind: 'update',
    folder: repo,
    message: 'Lookups keep only items the search showed (#8281)',
  }),
);
