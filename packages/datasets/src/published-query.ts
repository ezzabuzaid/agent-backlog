import type { QueryFormat } from '@zukhruf/evals/ranking';
import z from 'zod';

const publishedQuery = z.object({
  text: z.string(),
  at: z.string(),
  release: z.string(),
  role: z.enum(['dev', 'test']),
  group: z.string(),
});

export type PublishedQuery = Readonly<z.infer<typeof publishedQuery>>;

export class PublishedQueryFormat implements QueryFormat<PublishedQuery> {
  readonly fields = publishedQuery.keyof().options.map(
    (name) =>
      [
        {
          name,
          type: 'BYTE_ARRAY',
          converted_type: 'UTF8',
          repetition_type: 'REQUIRED',
        },
      ] as const,
  );

  parse(row: Readonly<Record<string, unknown>>): PublishedQuery {
    return publishedQuery.parse(row);
  }

  stringify({ text, at, release, role, group }: PublishedQuery) {
    return { text, at, release, role, group };
  }
}
