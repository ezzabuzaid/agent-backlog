import { type SemaphoreSlim } from '@zukhruf/async';

import { type Pair } from '../sources/backlog.ts';
import { synthesize, type zdrModel } from './model.ts';
import { type Plan } from './plan.ts';
import { overlap, tokens } from './sampling.ts';

/**
 * A job's synthetic pairs: each stratum's order is walked in waves until its
 * quota is kept. `spent` is what the run spent before the job, and the result's
 * `spent` what it spent after: the calls that the cache did not answer.
 */
export async function generate({
  plan: { job, examples, strata, limit },
  model,
  modelId,
  semaphore,
  zdr,
  hits,
  spent: spentBefore,
  maxCalls,
  kept: keptPerJob,
  budget,
  maxOutputTokens,
}: {
  readonly plan: Plan;
  readonly model: ReturnType<typeof zdrModel>;
  readonly modelId: string;
  readonly semaphore: SemaphoreSlim;
  readonly zdr: ReadonlySet<string>;
  readonly hits: ReadonlySet<string>;
  readonly spent: number;
  readonly maxCalls: number;
  readonly kept: number;
  readonly budget: number;
  readonly maxOutputTokens: number;
}): Promise<{
  readonly pairs: readonly Pair[];
  readonly calls: number;
  readonly served: ReadonlyMap<string, number>;
  readonly spent: number;
}> {
  let spent = spentBefore;
  const pairs: Pair[] = [];
  const served = new Map<string, number>();
  let calls = 0;
  for (const { order, quota } of strata) {
    let kept = 0;
    let next = 0;
    // Each wave asks for what is still missing, so no target past the one
    // that fills the quota is sent.
    while (kept < quota) {
      const wave = order.slice(next, next + quota - kept);
      if (wave.length === 0)
        throw new Error(
          `${job}: the seeded order ran out before ${quota} were kept.`,
        );
      if (calls + wave.length > maxCalls)
        throw new Error(
          `${job}: ${maxCalls} calls kept fewer than ${keptPerJob} queries.`,
        );
      if (spent > budget) throw new Error(`$${spent} spent; the run stops.`);
      next += wave.length;
      calls += wave.length;
      const results = await Promise.all(
        wave.map(async (target) => {
          using _ = await semaphore.acquire({ signal: undefined });
          return {
            target,
            ...(await synthesize(model, job, examples, target, {
              maxOutputTokens,
            })),
          };
        }),
      );
      for (const { target, query, endpoint, cost, responseId } of results) {
        if (endpoint === undefined || !zdr.has(endpoint))
          throw new Error(
            `${endpoint} served ${modelId}, and it is not on the ZDR list.`,
          );
        served.set(endpoint, (served.get(endpoint) ?? 0) + 1);
        if (responseId === undefined || !hits.has(responseId))
          spent += cost ?? 0;
        if (tokens(query).length === 0 || overlap(query, target) > limit)
          continue;
        pairs.push({
          queryId: `synthetic-${job}-${target.id}`,
          query,
          answer: Number(target.id),
        });
        kept++;
      }
    }
  }
  return { pairs, calls, served, spent };
}
