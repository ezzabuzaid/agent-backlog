import { createCohere } from '@ai-sdk/cohere';
import type { TestCollection } from '@zukhruf/evals/ranking';
import {
  rerankingCacheMiddleware,
  wrapRerankingModel,
} from '@zukhruf/model-middleware';
import { FusionRetriever, RerankRetriever } from '@zukhruf/retrieval';
import {
  MemoryExactSearch,
  OrMatch,
  SqliteBM25Retriever,
  SqliteEmbeddingRetriever,
  SqliteKeywordIndex,
  SqlitePassageStore,
  SqlitePassageVectors,
} from '@zukhruf/retrieval/sqlite';
import { wrapEmbeddingModel } from 'ai';

import { indexCollection } from '../indexing/collection-index.ts';

const RERANK_INSTRUCTION =
  'Instruction: Given a backlog search query, retrieve backlog items that describe the same work\nQuery: ';

const QUERY_INSTRUCTION =
  'Instruct: Given a backlog search query, retrieve backlog items that describe the same work\nQuery:';

// similar-reranked with the backlog task before the query: Voyage reranks with
// "instructions appended or prepended to the query" (its docs say so of
// rerank-2.5; rerank-3-lite is its drop-in upgrade), as the backlog
// instruction lifted Qwen3-Reranker from MRR@10 0.456 to 0.549 (#7982).
export default async function similarRerankedBacklog(
  collection: TestCollection,
  scope: AsyncDisposableStack,
  snapshot: string,
) {
  const {
    database,
    contract,
    model,
    store: modelCache,
  } = await indexCollection(collection, scope, snapshot);
  const store = new SqlitePassageStore({
    database,
    passages: contract.passages,
    // Every other column, as the filter names them; no code reads them.
    metadata: (columns) => columns,
  });
  const keywordIndex = new SqliteKeywordIndex({ store, table: contract.index });
  const anyWord = new SqliteBM25Retriever({
    matching: new OrMatch(keywordIndex),
  });
  const meaning = new SqliteEmbeddingRetriever({
    search: new MemoryExactSearch(
      new SqlitePassageVectors({ store, table: contract.vectors }),
    ),
    // Qwen3-Embedding embeds a query after an instruction and a document
    // with none (its model card), so only the query side wraps the model;
    // the wrapper keeps the provider and model id of the stored vectors.
    model: wrapEmbeddingModel({
      model,
      middleware: {
        specificationVersion: 'v4',
        transformParams: async ({ params }) => ({
          ...params,
          values: params.values.map((value) => `${QUERY_INSTRUCTION}${value}`),
        }),
      },
    }),
  });
  const similarWindow100 = new FusionRetriever({
    retrievers: {
      meaning: { retriever: meaning },
      words: { retriever: anyWord },
    },
    rankWindowSize: 100,
  });
  // OpenRouter's /rerank takes and gives Cohere's shape, so the AI SDK's Cohere
  // provider is its client. The provider sends no OpenRouter field, so its
  // fetch adds data_collection 'deny': OpenRouter refuses the call when no host
  // of the model keeps from training on prompts.
  const reranker = createCohere({
    baseURL: 'https://openrouter.ai/api/v1',
    apiKey: process.env.OPENROUTER_API_KEY,
    fetch: async (url, init) => {
      const request = JSON.parse(String(init?.body));
      return fetch(url, {
        ...init,
        body: JSON.stringify({
          ...request,
          provider: { data_collection: 'deny' },
        }),
      });
    },
  });
  return new RerankRetriever({
    retriever: similarWindow100,
    // The instruction joins the query before the cache, so the cache keys a
    // score by the query the service ranks with, and similar-reranked, which
    // sends the query as it is, reads none of these scores. The service's
    // scores drift between identical calls, so the first score of each query
    // and document is kept and a re-run reads it (#8124).
    model: wrapRerankingModel({
      model: reranker.reranking('mongodb/rerank-3-lite'),
      middleware: [
        {
          specificationVersion: 'v4',
          transformParams: async ({ params }) => ({
            ...params,
            query: `${RERANK_INSTRUCTION}${params.query}`,
          }),
        },
        rerankingCacheMiddleware({ store: modelCache }),
      ],
    }),
    rankWindowSize: 100,
  });
}
