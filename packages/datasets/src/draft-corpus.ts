import { MemoryCorpus } from '@zukhruf/evals/ranking';

import type { DocumentRow } from './gold-rows.ts';

export type DraftCorpus = {
  readonly table: string;
  readonly path: string;
  readonly documents: readonly DocumentRow[];
};

export function loadCorpus({ documents }: DraftCorpus): MemoryCorpus {
  return new MemoryCorpus(
    new Map(
      documents.map(({ _id, title, text }) => [
        _id,
        { title: title ?? undefined, text },
      ]),
    ),
  );
}
