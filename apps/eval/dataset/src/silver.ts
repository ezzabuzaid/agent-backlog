import { homedir } from 'node:os';

import { claudeCodeRoot } from '@deepagents/trajectory';
import { open } from '@zukhruf/sqlite-open';

import { bronzePath } from './bronze/bronze.ts';
import { refreshSilver } from './silver/refresh.ts';
import { warehousePath } from './silver/warehouse.ts';

const counts = await refreshSilver({
  root: claudeCodeRoot({ ...process.env, HOME: homedir() }),
  bronzePath,
  warehousePath,
});
for (const dataset of counts) {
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
  'lookups by seen': `
    SELECT seen AS key, count(*) AS n
    FROM silver_lookups
    GROUP BY seen
    ORDER BY seen`,
  'share of lookups shown': `
    SELECT 'shown' AS key, round(avg(seen = 'shown'), 4) AS n
    FROM silver_lookups`,
  'distinct normalized texts': `
    SELECT 'all' AS key, count(DISTINCT normalized_text) AS n
    FROM silver_query_texts
    WHERE status = 'computed'`,
  'groups by flag': `
    SELECT 'all' AS key, count(DISTINCT group_key) AS n
    FROM silver_query_groups
    UNION ALL
    SELECT l.flag AS key, count(DISTINCT g.group_key) AS n
    FROM silver_lookups AS l
    JOIN silver_query_texts AS t
      ON t.session_id = l.session_id
      AND t.trajectory_id = l.trajectory_id
      AND t.pick_tool_call_id = l.pick_tool_call_id
      AND t.pick_seq = l.pick_seq
    JOIN silver_query_groups AS g ON g.query_id = t.normalized_text
    WHERE t.status = 'computed'
    GROUP BY l.flag`,
};

using database = open(warehousePath, { readOnly: true });
for (const [measure, sql] of Object.entries(measures))
  for (const { key, n } of database.prepare(sql).all())
    console.log(`${measure}: ${String(key)} ${String(n)}`);
console.log(warehousePath);
