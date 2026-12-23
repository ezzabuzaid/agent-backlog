import { chmod, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';

import { readDerivedStatus, warehouse } from '@eltjs/elt-sqlite';
import { open } from '@zukhruf/sqlite-open';
import { z } from 'zod';

import { destination } from './destination.ts';
import pipeline from './pipeline.ts';

const count = z.object({ n: z.number() });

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
const statuses = new Map(
  readDerivedStatus(destination.path).datasets.map((status) => [
    status.dataset,
    status,
  ]),
);
for (const derived of pipeline.derived) {
  const { name } = derived;
  const status = statuses.get(name);
  if (status?.kind === 'view') {
    console.log(`${name}: ${rows(name)} rows`);
    continue;
  }
  if (status === undefined || !('inputs' in status))
    throw new Error(`${name} has no counts after the pipeline ran.`);
  const partsView = `${name}_parts`;
  const hasParts =
    'relations' in derived &&
    Array.isArray(derived.relations) &&
    derived.relations.includes(partsView);
  const parts = hasParts ? `, ${rows(partsView)} parts` : '';
  console.log(
    `${name}: ${rows(name)} rows${parts} (${status.computed} computed, ${status.empty} empty, ${status.failed} failed)`,
  );
}
for (const [measure, sql] of Object.entries(measures))
  for (const { key, n } of database.prepare(sql).all())
    console.log(`${measure}: ${String(key)} ${String(n)}`);
console.log(destination.path);
