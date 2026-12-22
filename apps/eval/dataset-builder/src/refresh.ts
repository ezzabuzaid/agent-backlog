import { chmod, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';

import { warehouse } from '@eltjs/elt-sqlite';
import { open } from '@zukhruf/sqlite-open';
import { z } from 'zod';

import { destination } from './destination.ts';
import pipeline from './pipeline.ts';

const count = z.object({ n: z.number() });
const derivedStatus = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('view') }),
  z.object({
    kind: z.literal('computed'),
    computed: z.number(),
    empty: z.number(),
    failed: z.number(),
  }),
]);

const measures = {
  'lookups by flag': `
    SELECT 'all' AS key, count(*) AS n
    FROM silver_lookups
    UNION ALL
    SELECT flag AS key, count(*) AS n
    FROM silver_lookups
    GROUP BY flag`,
  'lookups by reason': `
    SELECT coalesce(reason, 'kept') AS key, count(*) AS n
    FROM silver_lookups
    GROUP BY reason
    ORDER BY key`,
  'share of lookups kept': `
    SELECT 'kept' AS key, round(avg(kept), 4) AS n
    FROM silver_lookups`,
  'searches by flag': `
    SELECT 'all' AS key, count(*) AS n
    FROM silver_searches
    WHERE status = 'computed'
    UNION ALL
    SELECT flag AS key, count(*) AS n
    FROM silver_searches
    WHERE status = 'computed'
    GROUP BY flag`,
  'distinct normalized texts by flag': `
    SELECT 'all' AS key, count(DISTINCT normalized_text) AS n
    FROM silver_searches
    WHERE status = 'computed'
    UNION ALL
    SELECT flag AS key, count(DISTINCT normalized_text) AS n
    FROM silver_searches
    WHERE status = 'computed'
    GROUP BY flag`,
  'sessions with a search': `
    SELECT 'all' AS key, count(DISTINCT session_id) AS n
    FROM silver_searches
    WHERE status = 'computed'`,
};

// Every layer's rows come from private transcripts. mkdir sets the mode only on
// a folder it creates, so an existing folder is closed too.
const folder = dirname(destination.path);
await mkdir(folder, { recursive: true, mode: 0o700 });
await chmod(folder, 0o700);
{
  using database = open(destination.path);
  warehouse.apply(database, { rows: 'keep' });
}

const results = await pipeline.run();

using database = open(destination.path, { readOnly: true });
const rows = (relation: string) =>
  count.parse(database.prepare(`SELECT count(*) AS n FROM "${relation}"`).get())
    .n;
for (const { copy, count: written, deleted } of results)
  console.log(
    `${copy.from.name}: ${rows(copy.to.name)} rows (${written} written, ${deleted} deleted)`,
  );
for (const { name } of pipeline.derived) {
  const status = derivedStatus.parse(
    database
      .prepare(
        'SELECT kind, computed, empty, failed FROM derived_status WHERE dataset = ?',
      )
      .get(name),
  );
  if (status.kind === 'view') {
    console.log(`${name}: ${rows(name)} rows`);
    continue;
  }
  // A ComputedDataset does not say whether its rule is a table rule, so its
  // parts view, which elt names <name>_parts, is looked up in the file.
  const partsView = database
    .prepare("SELECT 1 FROM sqlite_schema WHERE type = 'view' AND name = ?")
    .get(`${name}_parts`);
  const parts =
    partsView === undefined ? '' : `, ${rows(`${name}_parts`)} parts`;
  console.log(
    `${name}: ${rows(name)} rows${parts} (${status.computed} computed, ${status.empty} empty, ${status.failed} failed)`,
  );
}
for (const [measure, sql] of Object.entries(measures))
  for (const { key, n } of database.prepare(sql).all())
    console.log(`${measure}: ${String(key)} ${String(n)}`);
console.log(destination.path);
