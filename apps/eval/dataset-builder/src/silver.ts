import { homedir } from 'node:os';

import { claudeCodeRoot } from '@deepagents/trajectory';
import { open } from '@zukhruf/sqlite-open';

import { warehousePath } from './destination.ts';
import { refreshSilver } from './silver/refresh.ts';

const { copies, datasets } = await refreshSilver({
  root: claudeCodeRoot({ ...process.env, HOME: homedir() }),
  path: warehousePath,
});
for (const { stream, rows, written, deleted } of copies)
  console.log(
    `${stream}: ${rows} rows (${written} written, ${deleted} deleted)`,
  );
for (const dataset of datasets) {
  const parts = dataset.kind === 'table rule' ? `, ${dataset.parts} parts` : '';
  const status =
    dataset.kind === 'view'
      ? ''
      : ` (${dataset.status.computed} computed, ${dataset.status.empty} empty, ${dataset.status.failed} failed)`;
  console.log(`${dataset.name}: ${dataset.rows} rows${parts}${status}`);
}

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

using database = open(warehousePath, { readOnly: true });
for (const [measure, sql] of Object.entries(measures))
  for (const { key, n } of database.prepare(sql).all())
    console.log(`${measure}: ${String(key)} ${String(n)}`);
console.log(warehousePath);
