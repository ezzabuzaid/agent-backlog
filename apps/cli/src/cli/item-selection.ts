import type {
  BacklogFilters,
  BacklogKind,
  BacklogStatus,
  ItemQuery,
  ItemSelection,
  ViewScope,
  WorkType,
} from '@agent-backlog/backlog';

import { invalidArguments } from './errors.ts';
import { nonBlank } from './values.ts';

export const SIMILAR_LIMIT = 10;

export type SearchSelection = Exclude<ItemSelection, { kind: 'session' }>;

interface SearchedItemsOptions {
  readonly kind?: BacklogKind;
  readonly workType?: WorkType;
  readonly status?: BacklogStatus;
  readonly query?: string;
  readonly similar?: string;
  readonly limit?: number;
  readonly item?: number[];
}

interface ListedItemsOptions extends SearchedItemsOptions {
  readonly session?: string;
}

/** The items that the filter and search options of a command name. */
export class SearchedItems {
  readonly #options: SearchedItemsOptions;

  constructor(options: SearchedItemsOptions) {
    this.#options = options;
  }

  filters(): Omit<BacklogFilters, 'repositoryId'> {
    const { kind, workType, status } = this.#options;
    return { kind, workType, status };
  }

  /** Throws when the options name the items in two ways. */
  select(): SearchSelection {
    const { item, limit } = this.#options;
    const words = nonBlank(this.#options.query);
    const similar = nonBlank(this.#options.similar);
    if (words !== undefined && similar !== undefined) {
      throw invalidArguments(
        'Use either --query or --similar, not both.',
        '--query',
        '--similar',
      );
    }
    if (item !== undefined) {
      if (words !== undefined || similar !== undefined) {
        throw invalidArguments(
          'Use either --item or a search, not both.',
          '--item',
          words === undefined ? '--similar' : '--query',
        );
      }
      return { kind: 'ids', ids: item };
    }
    if (words !== undefined) return { kind: 'keywords', words };
    if (similar !== undefined) {
      return { kind: 'similar', text: similar, limit: limit ?? SIMILAR_LIMIT };
    }
    return { kind: 'filters' };
  }
}

/** The items that `items list` names: a search, or the items of --session. */
export class ListedItems {
  readonly #options: ListedItemsOptions;
  readonly #searched: SearchedItems;

  constructor(options: ListedItemsOptions) {
    this.#options = options;
    this.#searched = new SearchedItems(options);
  }

  /** Throws when the options name the items in two ways. */
  query(scope: ViewScope): ItemQuery {
    return {
      scope,
      select: this.#select(),
      filters: this.#searched.filters(),
    };
  }

  #select(): ItemSelection {
    const { session, query, similar, item } = this.#options;
    if (session === undefined) return this.#searched.select();
    if (!session.trim()) {
      throw invalidArguments('--session takes a session ID.', '--session');
    }
    if (query !== undefined || similar !== undefined) {
      throw invalidArguments(
        'Use either --session or a search, not both.',
        '--session',
        query === undefined ? '--similar' : '--query',
      );
    }
    if (item !== undefined) {
      throw invalidArguments(
        'Use either --session or --item, not both.',
        '--session',
        '--item',
      );
    }
    return { kind: 'session', session };
  }
}
