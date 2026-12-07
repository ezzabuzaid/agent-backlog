import { BacklogSearchProvider, idsOf } from './backlog-search.ts';

/** Today's `list --search`: every item that holds every word, best BM25 first. */
export default class SearchProvider extends BacklogSearchProvider {
  constructor(options: { readonly id?: string } = {}) {
    super('search', options);
  }

  protected async rank(query: string): Promise<number[]> {
    const found = await this.search.everyWord.retrieve(query, {
      topK: this.search.passageCount,
    });
    return idsOf(found.passages);
  }
}
