import { BacklogSearchProvider, idsOf } from './backlog-search.ts';
import { fusedOrder } from './fused-order.ts';

/**
 * The merge candidate: the items of today's `list --search`, ranked by the
 * search by meaning and words.
 */
export default class AllWordsFusedProvider extends BacklogSearchProvider {
  constructor(options: { readonly id?: string } = {}) {
    super('all-words-fused', options);
  }

  protected async rank(query: string): Promise<number[]> {
    const found = await this.search.everyWord.retrieve(query, {
      topK: this.search.passageCount,
    });
    const matches = idsOf(found.passages);
    if (matches.length === 0) return [];
    const fused = await this.search.meaningAndWords.retrieve(query, {
      topK: matches.length,
    });
    return fusedOrder(matches, idsOf(fused.passages));
  }
}
