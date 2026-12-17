import { z } from 'zod';

import { type Plan } from './plan.ts';
import { type Document, type Example, type Job, prompt } from './prompt.ts';

/** The most a ZDR endpoint of the model charges a token, in and out. */
export type Price = { readonly prompt: number; readonly completion: number };

// The costliest ZDR endpoint of the model, so the estimate is a bound
// whichever of them OpenRouter routes to.
const ZdrEndpoints = z.object({
  data: z.array(
    z.object({
      model_id: z.string(),
      provider_name: z.string(),
      pricing: z.object({ prompt: z.string(), completion: z.string() }),
    }),
  ),
});

/**
 * The model's endpoints on OpenRouter's Zero Data Retention list: how many,
 * their provider names and the highest price among them.
 */
export async function zdrEndpoints(model: string): Promise<{
  readonly count: number;
  readonly names: ReadonlySet<string>;
  readonly price: Price;
}> {
  const endpoints = ZdrEndpoints.parse(
    await (await fetch('https://openrouter.ai/api/v1/endpoints/zdr')).json(),
  ).data.filter(({ model_id }) => model_id === model);
  if (endpoints.length === 0)
    throw new Error(`${model} has no endpoint on OpenRouter's ZDR list.`);
  return {
    count: endpoints.length,
    names: new Set(endpoints.map(({ provider_name }) => provider_name)),
    price: {
      prompt: Math.max(
        ...endpoints.map(({ pricing }) => Number(pricing.prompt)),
      ),
      completion: Math.max(
        ...endpoints.map(({ pricing }) => Number(pricing.completion)),
      ),
    },
  };
}

// 3 characters a token is below a tokenizer's average for English and code,
// and the pilot measured up to 1.25 times that, so the count is high.
const promptTokens = (
  job: Job,
  examples: readonly Example[],
  target: Document,
) => {
  const { system, prompt: text } = prompt(job, examples, target);
  return Math.ceil(((system.length + text.length) / 3) * 1.25);
};

/**
 * The bound of a job's cost: the targets the calls of each stratum can reach,
 * their prompt tokens, and every call at its most output tokens.
 */
export function jobEstimate(
  { job, examples, strata }: Plan,
  price: Price,
  {
    maxCalls,
    kept,
    maxOutputTokens,
  }: {
    readonly maxCalls: number;
    readonly kept: number;
    readonly maxOutputTokens: number;
  },
): {
  readonly calls: number;
  readonly promptTokens: number;
  readonly cost: number;
} {
  const targets = strata.flatMap(({ order, quota }) =>
    order.slice(0, Math.ceil((maxCalls * quota) / kept)),
  );
  const input = targets.reduce(
    (sum, target) => sum + promptTokens(job, examples, target),
    0,
  );
  const cost =
    input * price.prompt + targets.length * maxOutputTokens * price.completion;
  return { calls: targets.length, promptTokens: input, cost };
}
