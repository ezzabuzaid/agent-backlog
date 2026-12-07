import { BacklogSearchProvider, idsOf } from './backlog-search.ts';

/** The limit of `list --similar` when the caller names none. */
const TOP_K = 10;

/**
 * Today's `list --similar`: the ten items most like the query by meaning and
 * by words. It has no fallback to words alone, so a failed embedding fails
 * the test instead of scoring another search.
 */
export default class SimilarProvider extends BacklogSearchProvider {
  constructor(options: { readonly id?: string } = {}) {
    super('similar', options);
  }

  protected async rank(query: string): Promise<number[]> {
    const found = await this.search.meaningAndWords.retrieve(query, {
      topK: TOP_K,
    });
    return idsOf(found.passages);
  }
}
