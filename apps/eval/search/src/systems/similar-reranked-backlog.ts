import { createCohere } from '@ai-sdk/cohere';
import type { Topics } from '@capricious/collections';
import {
  rerankingCacheMiddleware,
  rerankingInstructionMiddleware,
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
import { z } from 'zod';

import { indexVectors } from '../indexing/collection-index.ts';
import { settings } from '../startup.ts';

const RERANK_INSTRUCTION =
  'Instruction: Given a backlog search query, retrieve backlog items that describe the same work\nQuery: ';

// similar-reranked with the backlog task before the query, which lifted
// Qwen3-Reranker from MRR@10 0.456 to 0.549 (#7982). Cohere says that Rerank 5
// "doesn't support instructions that change how relevance is judged"
// (https://docs.cohere.com/docs/rerank), so to cohere/rerank-5-fast the task is
// only more text in the query.
export default async function similarRerankedBacklog(
  collection: Topics,
  scope: AsyncDisposableStack,
  snapshot: string,
) {
  const {
    database,
    contract,
    model,
    store: modelCache,
  } = await indexVectors(collection, scope, snapshot);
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
    model,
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
  // fetch adds them. The backlog's text is private: `only` pins the host to
  // Cohere, and `zdr` requires zero data retention. A host with Safety
  // Retention, which may keep prompts to prevent abuse, is excluded only when
  // the account's privacy setting is "ZDR only"
  // (https://openrouter.ai/docs/guides/routing/provider-selection).
  const reranker = createCohere({
    baseURL: 'https://openrouter.ai/api/v1',
    apiKey: settings.OPENROUTER_API_KEY,
    fetch: async (url, init) => {
      const request = z
        .looseObject({})
        .parse(JSON.parse(z.string().parse(init?.body)));
      return fetch(url, {
        ...init,
        body: JSON.stringify({
          ...request,
          provider: { only: ['cohere'], zdr: true },
        }),
      });
    },
  });
  return new RerankRetriever({
    retriever: similarWindow100,
    // The instruction joins the query before the cache, so the cache keys a
    // score by the query the service ranks with, and similar-reranked, which
    // sends the query as it is, reads none of these scores.
    // The first score of each query and document is kept, so a re-run reads it
    // and pays nothing. Scores drift between identical calls on rerank-3-lite
    // (#8124); on cohere/rerank-5-fast nobody has measured it.
    model: wrapRerankingModel({
      model: reranker.reranking('cohere/rerank-5-fast'),
      middleware: [
        rerankingInstructionMiddleware({ instruction: RERANK_INSTRUCTION }),
        rerankingCacheMiddleware({ store: modelCache }),
      ],
    }),
    rankWindowSize: 100,
  });
}
