import { fileURLToPath } from 'node:url';

import { createOpenRouter } from '@openrouter/ai-sdk-provider';
import {
  type LanguageModelCacheHit,
  cacheMiddleware,
} from '@zukhruf/model-middleware';
import { SqliteModelCacheStore } from '@zukhruf/model-middleware/sqlite';
import { open } from '@zukhruf/sqlite-open';
import { generateText, wrapLanguageModel } from 'ai';
import { z } from 'zod';

import { settings } from '../startup.ts';
import {
  type Document,
  type Example,
  JOBS,
  type Job,
  prompt,
} from './prompt.ts';

// The cache of every generation, so a re-run pays nothing: this project's own
// file, begun on 2026-12-16 (#8778) as a copy of the search root's cache
// (apps/eval/search/src/indexing/collection-index.ts). Its table and store are
// written twice (strike 2): mirror a change in both files.
const CACHE = fileURLToPath(
  new URL('../../output/cache/model-cache.sqlite', import.meta.url),
);
const CACHE_TABLE = 'model_cache';

/** The store of the model cache; the scope closes its database. */
export function modelCache(scope: DisposableStack): SqliteModelCacheStore {
  const database = open(CACHE, { timeout: 10_000 });
  scope.defer(() => database.close());
  SqliteModelCacheStore.declaration(CACHE_TABLE).apply(database, {
    rows: 'keep',
  });
  return new SqliteModelCacheStore({ database, table: CACHE_TABLE });
}

/**
 * A chat model on OpenRouter that only Zero Data Retention endpoints may
 * serve (provider routing `zdr`): OpenRouter refuses the call when the model
 * has none. Each answer is kept in the store, and a kept answer calls nothing.
 * A query is one line, so the model reasons at the least effort its endpoints
 * take: `none`, or `minimal` where reasoning cannot be turned off.
 */
export function zdrModel(
  modelId: string,
  store: SqliteModelCacheStore,
  {
    reasoning,
    onHit,
  }: {
    readonly reasoning: 'none' | 'minimal';
    readonly onHit?: (hit: LanguageModelCacheHit) => void;
  },
) {
  if (settings.OPENROUTER_API_KEY === undefined)
    throw new Error('OPENROUTER_API_KEY is not set.');
  const openrouter = createOpenRouter({ apiKey: settings.OPENROUTER_API_KEY });
  return wrapLanguageModel({
    model: openrouter.chat(modelId, {
      provider: { zdr: true },
      reasoning: { effort: reasoning },
      usage: { include: true },
    }),
    middleware: cacheMiddleware({ store, onHit }),
  });
}

/** What one call gave: the query, the endpoint that served it and its cost. */
export type Synthesized = {
  readonly query: string;
  readonly finishReason: string;
  readonly responseId: string | undefined;
  readonly endpoint: string | undefined;
  readonly cost: number | undefined;
  readonly inputTokens: number | undefined;
  readonly outputTokens: number | undefined;
};

// The fields of OpenRouter's provider metadata that a generation reads.
const OpenRouterMetadata = z.object({
  provider: z.string().optional(),
  usage: z.object({ cost: z.number().optional() }).optional(),
});

/** The query that the model writes for the target, on its first line. */
export async function synthesize(
  model: ReturnType<typeof zdrModel>,
  job: Job,
  examples: readonly Example[],
  target: Document,
  { maxOutputTokens }: { readonly maxOutputTokens: number },
): Promise<Synthesized> {
  const result = await generateText({
    model,
    ...prompt(job, examples, target),
    maxOutputTokens,
  });
  const line =
    result.text
      .split('\n')
      .map((text) => text.trim())
      .find((text) => text.length > 0) ?? '';
  const metadata = OpenRouterMetadata.optional().parse(
    result.finalStep.providerMetadata?.['openrouter'],
  );
  return {
    query: line
      .replace(new RegExp(`^${JOBS[job].label}:\\s*`, 'i'), '')
      .replace(/^["'`]+|["'`]+$/g, '')
      .trim(),
    finishReason: result.finishReason,
    responseId: result.finalStep.response.id,
    endpoint: metadata?.provider,
    cost: metadata?.usage?.cost,
    inputTokens: result.usage.inputTokens,
    outputTokens: result.usage.outputTokens,
  };
}
