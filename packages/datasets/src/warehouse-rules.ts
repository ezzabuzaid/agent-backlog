import type { DatabaseSync } from 'node:sqlite';

import z from 'zod';

const state = z.enum(['waiting', 'refreshing', 'current', 'failed']);
const derivedDatasets = z.array(
  z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('view'), dataset: z.string(), state }),
    z.object({
      kind: z.literal('computed'),
      dataset: z.string(),
      state,
      // Absent until the first refresh of the dataset has counted its inputs.
      inputs: z.number().nullable(),
      failed: z.number().nullable(),
      pending: z.number().nullable(),
    }),
  ]),
);
const distinctRules = z.array(z.object({ rule: z.string() }));

type DerivedDataset = z.infer<typeof derivedDatasets>[number];

// derived_status keeps the row of a dataset that the pipeline no longer
// declares, after its relation is gone.
const withRelation = `
  SELECT dataset, kind, state, inputs, failed, pending
  FROM derived_status
  WHERE dataset IN (SELECT name FROM sqlite_schema)
  ORDER BY dataset`;

function describeIncomplete(derived: DerivedDataset): string[] {
  const { kind, dataset, state } = derived;
  if (kind === 'view' || derived.inputs === null)
    return state === 'current' ? [] : [`${dataset} is ${state}`];
  const { inputs, failed, pending } = derived;
  if (state === 'current' && failed === 0 && pending === 0) return [];
  return [
    `${dataset} is ${state}, with ${failed} failed and ${pending} pending of ${inputs} inputs`,
  ];
}

/** The rule of each computed dataset, from a warehouse that is complete. */
export function readRules(sql: DatabaseSync): Map<string, string> {
  const datasets = derivedDatasets.parse(sql.prepare(withRelation).all());
  const incomplete = datasets.flatMap(describeIncomplete);
  if (incomplete.length > 0)
    throw new Error(
      `The warehouse is not complete: ${incomplete.join('; ')}: run the pipeline to the end first.`,
    );
  const rules = new Map<string, string>();
  for (const { dataset, kind } of datasets) {
    if (kind === 'view') continue;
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
