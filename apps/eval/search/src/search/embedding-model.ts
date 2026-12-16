import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { wrapEmbeddingModel } from 'ai';

import '../startup.ts';

/** A model that the query side can wrap with QUERY_INSTRUCTION. */
export type WrappableModel = Parameters<typeof wrapEmbeddingModel>[0]['model'];

/** The llama.cpp router on the Mac mini, which serves the search's model. */
const MAC_MINI = 'http://mac-mini.tailf1764a.ts.net:9931/v1';

/**
 * Qwen3-Embedding-0.6B on the llama.cpp server of AGENT_BACKLOG_EMBEDDING_URL,
 * else the Mac mini's, as agent-backlog's CLI and its eval name it.
 */
export function embeddingModel() {
  return createOpenAICompatible({
    name: 'llama.cpp',
    baseURL: process.env['AGENT_BACKLOG_EMBEDDING_URL'] ?? MAC_MINI,
  }).embeddingModel('Qwen/Qwen3-Embedding-0.6B-GGUF:Q8_0');
}
