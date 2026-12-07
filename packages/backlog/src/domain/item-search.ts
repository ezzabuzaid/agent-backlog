import type { BacklogFilters } from './backlog-item.ts';
import type { MaybePromise } from './backlog.ts';

/**
 * Why a search by meaning found some or all of its items by words alone, as
 * plain JSON: its name, its code and its text.
 */
export interface SearchWarning {
  readonly name: string;
  readonly code: string;
  readonly message: string;
}

/** The ids that `similar` found, best first, and how it found them. */
export type SimilarItems =
  | {
      readonly found: 'by meaning and words';
      readonly ids: number[];
      /** The items it could not search by meaning; undefined when none. */
      readonly warning: SearchWarning | undefined;
    }
  | {
      readonly found: 'by words';
      readonly ids: number[];
      readonly warning: SearchWarning;
    };

/**
 * The searches of the backlog's items. They run where the search index lives,
 * beside the database, so a backlog on another machine answers them too.
 */
export interface ItemSearch {
  /** The ids of the items that hold every word, best match first. */
  keywords(words: string, filters: BacklogFilters): MaybePromise<number[]>;
  /** The ids of the items most like the text, by meaning and by words. */
  similar(
    text: string,
    filters: BacklogFilters,
    limit: number,
  ): MaybePromise<SimilarItems>;
}
