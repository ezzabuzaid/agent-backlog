import { settings } from './startup.ts';

import { hash } from 'node:crypto';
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

/**
 * The two jobs a synthetic query stands in for: the text an agent gives
 * `items list --similar` to find an item, and the title an agent files for
 * the same work again, not knowing the item exists.
 */
export type Job = 'similar' | 'duplicate';

/** A document of the corpus, as the systems index it. */
export type Item = {
  readonly id: string;
  readonly title: string;
  readonly text: string;
};

/** A real query of a job and the item that answers it. */
export type Example = { readonly query: string; readonly item: Item };

// The cache of every generation, so a re-run pays nothing: this project's own
// file, begun on 2026-12-16 (#8778) as a copy of the search root's cache
// (apps/eval/search/src/indexing/collection-index.ts). Its table and store are
// written twice (strike 2): mirror a change in both files.
const CACHE = fileURLToPath(
  new URL('../output/cache/model-cache.sqlite', import.meta.url),
);
const CACHE_TABLE = 'model_cache';

// Promptagator's prompt holds at most 8 examples; each item is cut so the
// prompt of the costliest candidate stays small.
const EXAMPLE_CHARACTERS = 600;
const TARGET_CHARACTERS = 2_000;

const JOBS = {
  similar: {
    task: 'An agent works in a repository whose backlog is searched with `agent-backlog list --similar "<text>"`, which ranks the items by meaning. Given a backlog item, write the text the agent passes to --similar when it looks for this item.',
    label: 'Search',
  },
  duplicate: {
    task: 'An agent is about to file a backlog item for a piece of work. It does not know that the backlog already holds an item for the same work. Given that existing item, write the title the agent gives the new item it files for this same work.',
    label: 'Title',
  },
} as const satisfies Record<Job, { task: string; label: string }>;

/** The words of a text, lowercased, as letters and digits. */
export function tokens(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

/** The share of the query's tokens that the item's title or text holds. */
export function overlap(query: string, item: Item): number {
  const words = tokens(query);
  if (words.length === 0) return 0;
  const vocabulary = new Set(tokens(`${item.title}\n${item.text}`));
  return words.filter((word) => vocabulary.has(word)).length / words.length;
}

/** The p-th quantile of the values, with linear interpolation as numpy's default. */
export function quantile(values: readonly number[], p: number): number {
  const sorted = values.toSorted((a, b) => a - b);
  const at = (sorted.length - 1) * p;
  const below = Math.floor(at);
  const above = Math.min(below + 1, sorted.length - 1);
  return sorted[below]! + (sorted[above]! - sorted[below]!) * (at - below);
}

/** The values in an order that the seed alone sets: by sha256 of seed and id. */
export function seeded<T>(
  values: readonly T[],
  id: (value: T) => string,
  seed: string,
): T[] {
  const key = (value: T) => hash('sha256', `${seed}:${id(value)}`, 'hex');
  return values
    .map((value) => ({ value, key: key(value) }))
    .toSorted((a, b) => {
      if (a.key < b.key) return -1;
      if (a.key > b.key) return 1;
      return 0;
    })
    .map(({ value }) => value);
}

/**
 * `count` items in the status mix of the real answers of a job, in the seeded
 * order, none of them excluded (the items of the examples).
 */
export function sampleTargets({
  items,
  done,
  doneShare,
  exclude,
  count,
  seed,
}: {
  readonly items: readonly Item[];
  readonly done: ReadonlySet<string>;
  readonly doneShare: number;
  readonly exclude: ReadonlySet<string>;
  readonly count: number;
  readonly seed: string;
}): Item[] {
  const order = seeded(
    items.filter(({ id }) => !exclude.has(id)),
    ({ id }) => id,
    seed,
  );
  const doneCount = Math.round(count * doneShare);
  return [
    ...order.filter(({ id }) => done.has(id)).slice(0, doneCount),
    ...order.filter(({ id }) => !done.has(id)).slice(0, count - doneCount),
  ];
}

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

/** The prompt of one target: the job, the real examples, then the target. */
export function prompt(
  job: Job,
  examples: readonly Example[],
  target: Item,
): { readonly system: string; readonly prompt: string } {
  const { task, label } = JOBS[job];
  const shown = (item: Item, characters: number) =>
    `Item: ${item.title}\n${item.text.slice(0, characters)}`;
  return {
    system: [
      task,
      'The examples are real ones. Write in their style and length.',
      'Do not copy any span of 3 or more consecutive words from the item.',
      `Answer with the ${label.toLowerCase()} alone, on one line, with no quotes and no label.`,
    ].join('\n'),
    prompt: [
      ...examples.map(
        ({ item, query }) =>
          `${shown(item, EXAMPLE_CHARACTERS)}\n${label}: ${query}`,
      ),
      `${shown(target, TARGET_CHARACTERS)}\n${label}:`,
    ].join('\n\n'),
  };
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
  target: Item,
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
