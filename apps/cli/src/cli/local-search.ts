import { homedir } from 'node:os';

import type {
  BacklogFilters,
  ItemSearch,
  SimilarItems,
} from '@agent-backlog/backlog';
import type { BacklogRepository } from '@agent-backlog/backlog-store';

/**
 * The searches of the index beside the local database. The search modules
 * load only when a search runs, so the other commands pay nothing for them,
 * and each search builds its index pass again, so it sees every write before
 * it.
 */
export class LocalSearch implements ItemSearch {
  readonly #directory: string;
  readonly #store: BacklogRepository;

  constructor(directory: string, store: BacklogRepository) {
    this.#directory = directory;
    this.#store = store;
  }

  async keywords(words: string, filters: BacklogFilters): Promise<number[]> {
    const { search } = await this.#open();
    return await search.keywords(words, filters);
  }

  async similar(
    text: string,
    filters: BacklogFilters,
    limit: number,
  ): Promise<SimilarItems> {
    const { apiKey, searchModule, search } = await this.#open();
    if (apiKey === undefined)
      throw new searchModule.OpenRouterKeyMissingError();
    const found = await search.similar(text, filters, limit);
    if (found.found === 'by meaning and words') return found;
    // The warning crosses to a remote client as JSON, which keeps no Error.
    const { name, code, message } = found.warning;
    return { ...found, warning: { name, code, message } };
  }

  async #open() {
    const searchModule = await import('@agent-backlog/search');
    const apiKey = await searchModule.openRouterApiKey(
      process.env,
      process.platform,
      homedir(),
    );
    const search = new searchModule.BacklogSearch({
      directory: this.#directory,
      repository: this.#store,
      model: searchModule.openRouterEmbeddingModel(apiKey),
      clock: globalThis,
    });
    return { apiKey, searchModule, search };
  }
}
