import type { DatabaseSync } from 'node:sqlite';

import z from 'zod';

const computedDatasets = z.array(z.object({ dataset: z.string() }));
const distinctRules = z.array(z.object({ rule: z.string() }));

// derived_status keeps the row of a dataset that the pipeline no longer
// declares, after its relation is gone.
const computedWithRelation = `
  SELECT dataset
  FROM derived_status
  WHERE kind = 'computed'
    AND dataset IN (SELECT name FROM sqlite_schema)
  ORDER BY dataset`;

export function readRules(sql: DatabaseSync): Map<string, string> {
  const rules = new Map<string, string>();
  for (const { dataset } of computedDatasets.parse(
    sql.prepare(computedWithRelation).all(),
  )) {
    const [first, ...others] = distinctRules.parse(
      sql.prepare(`SELECT DISTINCT rule FROM "${dataset}" ORDER BY rule`).all(),
    );
    if (others.length > 0)
      throw new Error(
        `${dataset} holds rows of ${others.length + 1} rules, so no one rule made it: run its pipeline to the end first.`,
      );
    // A dataset with no row has no rule in the warehouse to record.
    if (first !== undefined) rules.set(dataset, first.rule);
  }
  return rules;
}
