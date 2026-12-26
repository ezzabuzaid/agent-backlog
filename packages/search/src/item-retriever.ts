import type {
  Filter,
  RetrievalResult,
  Retriever,
  StoredPassage,
} from '@zukhruf/retrieval';

import type { BacklogFilters } from '@agent-backlog/backlog';

/**
 * Finds backlog items with a retriever of passages. The index keeps one
 * passage per item: its source is the item id, and its metadata is what the
 * backlog filters read.
 */
export class ItemRetriever {
  readonly #passages: Retriever<string, StoredPassage>;

  constructor(passages: Retriever<string, StoredPassage>) {
    this.#passages = passages;
  }

  /**
   * The ids of at most `limit` items that pass the filters, best first, and
   * the retrievers of a fusion that could not answer, by name.
   */
  async retrieve(
    text: string,
    filters: BacklogFilters,
    limit: number,
  ): Promise<{
    readonly ids: number[];
    readonly failures: RetrievalResult['failures'];
  }> {
    const metadata = {
      repository_id: filters.repositoryId,
      kind: filters.kind,
      work_type: filters.workType,
      status: filters.status,
    };
    const filter: Filter = {
      operator: 'AND',
      conditions: Object.entries(metadata).flatMap(([column, value]) =>
        value === undefined
          ? []
          : [{ field: `metadata.${column}`, operator: '==', value }],
      ),
    };
    const { passages, failures } = await this.#passages.retrieve(text, {
      filter,
      topK: limit,
    });
    return {
      ids: passages.map(({ passage }) => Number(passage.source)),
      failures,
    };
  }
}
