import type { System } from '@capricious/cli';
import { type QueryFormat, Topics } from '@zukhruf/evals/ranking';
import { z } from 'zod';

/**
 * A lookup as the agent ran it: the text it searched with, as the `query` of
 * a `QueryBundle`, so a keyword retriever matches it and the judge reads it
 * (capricious ADR 0005); the time of the search; and the Claude Code session
 * that ran it.
 */
export type LookupQuery = {
  readonly query: string;
  readonly at: string;
  readonly session: string;
};

const row = z.object({
  text: z.string(),
  at: z.iso.datetime(),
  session: z.string().min(1),
});

/**
 * A row of the lookups' `queries.jsonl`: its `text` and the context that
 * apps/eval/dataset/src/builders/lookup-context.ts adds to it. A row with no
 * context is refused.
 */
export const lookupQuery: QueryFormat<LookupQuery> = {
  fields: ['text', 'at', 'session'].map((name) => [
    {
      name,
      type: 'BYTE_ARRAY',
      converted_type: 'UTF8',
      repetition_type: 'REQUIRED',
    },
  ]),
  parse: (fields) => {
    const { text, at, session } = row.parse(fields);
    return { query: text, at, session };
  },
  stringify: ({ query, at, session }) => ({ text: query, at, session }),
};

/**
 * A system that answers by the text alone, as a system of lookups: it gets
 * the topics with each query's text and answers that text, so it ranks as it
 * does over a collection of text queries and writes the same run.
 */
export function byText(system: System): System<LookupQuery> {
  return async (collection, scope, snapshot) => {
    const retriever = await system(textTopics(collection), scope, snapshot);
    return {
      retrieve: (query, options) => retriever.retrieve(query.query, options),
    };
  };
}

/** The topics of lookups with each query as its text. */
export function textTopics(collection: Topics<LookupQuery>): Topics {
  return new Topics({
    corpus: collection.corpus,
    queries: new Map(
      [...collection.queries].map(([id, { query }]) => [id, query]),
    ),
    ignoreIdenticalIds: collection.ignoreIdenticalIds,
  });
}
