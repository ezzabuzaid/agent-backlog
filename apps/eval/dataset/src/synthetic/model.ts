import { fileURLToPath } from 'node:url';

import { createOpenRouter } from '@openrouter/ai-sdk-provider';
import { SqliteDatabase } from '@zukhruf/database/sqlite';
import {
  type LanguageModelCacheHit,
  ModelCacheStore,
  cacheMiddleware,
} from '@zukhruf/model-middleware';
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

// Strike-2 copy of apps/eval/search/src/indexing/collection-index.ts's cache: mirror a change in both.
const CACHE = fileURLToPath(
  new URL('../../output/cache/model-cache.sqlite', import.meta.url),
);
const CACHE_TABLE = 'model_cache';

export function modelCache(scope: DisposableStack): ModelCacheStore {
  const database = open(CACHE, { timeout: 10_000 });
  scope.defer(() => database.close());
  return new ModelCacheStore(new SqliteDatabase(database), {
    table: CACHE_TABLE,
  });
}

// A query is one line, so reasoning takes the least effort the endpoints allow.
export function zdrModel(
  modelId: string,
  store: ModelCacheStore,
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

export type Synthesized = {
  readonly query: string;
  readonly finishReason: string;
  readonly responseId: string | undefined;
  readonly endpoint: string | undefined;
  readonly cost: number | undefined;
  readonly inputTokens: number | undefined;
  readonly outputTokens: number | undefined;
};

const OpenRouterMetadata = z.object({
  provider: z.string().optional(),
  usage: z.object({ cost: z.number().optional() }).optional(),
});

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
