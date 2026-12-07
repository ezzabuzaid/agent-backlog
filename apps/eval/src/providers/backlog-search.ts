import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { embeddingCacheMiddleware } from '@zukhruf/embedding-cache';
import { SqliteEmbeddingCacheStore } from '@zukhruf/embedding-cache/sqlite';
import { open } from '@zukhruf/sqlite-open';
import { wrapEmbeddingModel } from 'ai';
import type {
  ApiProvider,
  CallApiContextParams,
  ProviderResponse,
} from 'promptfoo';

import {
  embeddingModel,
  searchIndex,
  searchRetrievers,
} from '@agent-backlog/search';

import '../startup.ts';

/** The llama.cpp router on the Mac mini, which serves the search's model. */
const MAC_MINI = 'http://mac-mini.tailf1764a.ts.net:9931/v1';
const QUERY_VECTORS = fileURLToPath(
  new URL('../../data/query-vectors.sqlite', import.meta.url),
);
const TABLE = 'query_vectors';

/**
 * The CLI's retrievers over the live search index, read-only, and its
 * passage count. The model embeds each query once: a rerun reads its vector
 * from data/query-vectors.sqlite.
 */
export function backlogSearch() {
  const vectors = open(QUERY_VECTORS, { timeout: 10_000 });
  SqliteEmbeddingCacheStore.declaration(TABLE).apply(vectors, {
    rows: 'keep',
  });
  const model = wrapEmbeddingModel({
    model: embeddingModel(process.env.AGENT_BACKLOG_EMBEDDING_URL ?? MAC_MINI),
    middleware: embeddingCacheMiddleware({
      store: new SqliteEmbeddingCacheStore({ database: vectors, table: TABLE }),
    }),
  });
  const { vectorizer } = searchIndex({
    directory: join(homedir(), '.agent-backlog'),
    model,
  });
  const database = open(vectorizer.into.path, { readOnly: true });
  const counted = database
    .prepare(`SELECT count(*) AS count FROM "${vectorizer.contract.passages}"`)
    .get();
  return {
    ...searchRetrievers({ database, contract: vectorizer.contract, model }),
    // Each item is one passage, so this topK leaves no match out.
    passageCount: Number(counted?.count),
  };
}

/** The query of a test and the ids its answer leaves out. */
function queryOf(context: CallApiContextParams | undefined): {
  readonly query: string;
  readonly exclude: ReadonlySet<number>;
} {
  const query = context?.vars['query'];
  const exclude = context?.vars['exclude'] ?? [];
  if (typeof query !== 'string')
    throw new TypeError(
      `vars.query is the text to search, not ${JSON.stringify(query)}`,
    );
  if (!Array.isArray(exclude) || !exclude.every(Number.isInteger))
    throw new TypeError(
      `vars.exclude is a list of item ids, not ${JSON.stringify(exclude)}`,
    );
  return { query, exclude: new Set(exclude.map(Number)) };
}

/** The item ids of the passages, in their order. */
export function idsOf(
  passages: readonly { readonly passage: { readonly source: string } }[],
): number[] {
  return passages.map(({ passage }) => Number(passage.source));
}

/**
 * The ids, best first, as the [{ id, score }] that @zukhruf/evals/ranking
 * reads, without the excluded ones. The score is the place from the end: the
 * scorers sort by score and break a tie by id, so a retriever's own score
 * would reorder its ties, and the list is the order the CLI prints.
 */
function answer(
  ids: readonly number[],
  exclude: ReadonlySet<number>,
): ProviderResponse {
  const kept = ids.filter((id) => !exclude.has(id));
  return {
    output: JSON.stringify(
      kept.map((id, index) => ({ id: String(id), score: kept.length - index })),
    ),
  };
}

/**
 * A promptfoo provider that answers each test with the ids one of the CLI's
 * searches finds for its query; each search gives only its ranking.
 */
export abstract class BacklogSearchProvider implements ApiProvider {
  readonly #id: string;
  protected readonly search = backlogSearch();

  constructor(defaultId: string, options: { readonly id?: string } = {}) {
    this.#id = options.id ?? defaultId;
  }

  id(): string {
    return this.#id;
  }

  async callApi(
    _prompt: string,
    context?: CallApiContextParams,
  ): Promise<ProviderResponse> {
    const { query, exclude } = queryOf(context);
    return answer(await this.rank(query), exclude);
  }

  /** The item ids the search finds for the query, best first. */
  protected abstract rank(query: string): Promise<number[]>;
}
