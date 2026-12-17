import { type Document, type Example, type Job } from './prompt.ts';
import { overlap, quantile, sampleTargets, seeded } from './sampling.ts';

/** A real query, its id and the item that answers it. */
export type Real = {
  readonly id: string;
  readonly query: string;
  readonly answer: string;
};

/** Targets of one status in the seeded order, and how many of them to keep. */
export type Stratum = {
  readonly order: readonly Document[];
  readonly quota: number;
};

/** A job's few-shot examples, its targets and its overlap limit. */
export type Plan = {
  readonly job: Job;
  readonly examples: readonly Example[];
  readonly strata: readonly Stratum[];
  readonly limit: number;
};

/**
 * The plan of one job: examples from its pool, then the targets after the
 * pilot's in the status mix of its real answers, and the overlap limit at the
 * 90th percentile of its real queries.
 */
export function plan({
  job,
  items,
  item,
  reals,
  examplePool,
  done,
  seed,
  exampleCount,
  pilotTargets,
  kept,
}: {
  readonly job: Job;
  readonly items: readonly Document[];
  readonly item: (id: string) => Document;
  readonly reals: readonly Real[];
  readonly examplePool: readonly Real[];
  readonly done: ReadonlySet<string>;
  readonly seed: string;
  readonly exampleCount: number;
  readonly pilotTargets: number;
  readonly kept: number;
}): Plan {
  const examples = seeded(
    examplePool,
    ({ id }) => id,
    `${seed}:examples:${job}`,
  )
    .slice(0, exampleCount)
    .map(({ id, query, answer }) => ({ id, query, item: item(answer) }));
  const answers = reals.map(({ answer }) => answer);
  const doneShare =
    answers.filter((id) => done.has(id)).length / answers.length;
  const exampleIds = new Set(examples.flatMap(({ id, item }) => [id, item.id]));
  const sample = (count: number, share: number, exclude: ReadonlySet<string>) =>
    sampleTargets({
      items,
      done,
      doneShare: share,
      exclude,
      count,
      seed: `${seed}:targets:${job}`,
    });
  const pilot = sample(pilotTargets, doneShare, exampleIds);
  const exclude = new Set([...exampleIds, ...pilot.map(({ id }) => id)]);
  // Each status in the seeded order, to walk down until its share is kept.
  const doneKept = Math.round(kept * doneShare);
  const strata = [
    { order: sample(items.length, 1, exclude), quota: doneKept },
    { order: sample(items.length, 0, exclude), quota: kept - doneKept },
  ];
  return {
    job,
    examples: examples.map(({ query, item }): Example => ({ query, item })),
    strata,
    limit: quantile(
      reals.map(({ query, answer }) => overlap(query, item(answer))),
      0.9,
    ),
  };
}
