import type { Item, Pair } from './backlog.ts';

// A possessive ("#3753's rule") names a part of an item and "not covered by" names none, so neither counts.
const DUPLICATE_NOTE =
  /duplicates? (?:of )?#(\d+)|dup(?:licate)? of #(\d+)|same as #(\d+)|supersed(?:es|ed by) #(\d+)|(?:merged|folded) into #(\d+)(?!\d|'s)|subsumed (?:by|into|in) #(\d+)(?!\d|'s)|replaced by #(\d+)(?!\d|'s)|(?<!not )covered (?:by|in) #(\d+)(?!\d|'s)/i;

export class DuplicateNotes {
  /**
   * The task is to find an already filed item before filing, so only a note
   * naming an earlier (smaller) id counts. The query is the title because the
   * description holds close notes that name the answer. The query id is the
   * item's id, so a scorer can drop the item itself from a run.
   */
  pairs(items: readonly Item[]): Pair[] {
    const ids = new Set(items.map(({ id }) => id));
    return items.flatMap(({ id, title, description }) => {
      const named = Number(
        DUPLICATE_NOTE.exec(description)?.slice(1).find(Boolean),
      );
      if (named >= id || !ids.has(named)) return [];
      return [{ queryId: String(id), query: title, answer: named }];
    });
  }
}
