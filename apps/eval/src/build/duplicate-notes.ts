import type { Item, Pair } from './backlog.ts';

/**
 * The note in an item's description that names the item it duplicates: the
 * research notes' pairs.ts wordings, and the close notes that say the work
 * was merged, folded, subsumed, replaced or covered by another item. A
 * possessive ("#3753's rule") names a part of an item and "not covered by"
 * names none, so neither counts.
 */
const DUPLICATE_NOTE =
  /duplicates? (?:of )?#(\d+)|dup(?:licate)? of #(\d+)|same as #(\d+)|supersed(?:es|ed by) #(\d+)|(?:merged|folded) into #(\d+)(?!\d|'s)|subsumed (?:by|into|in) #(\d+)(?!\d|'s)|replaced by #(\d+)(?!\d|'s)|(?<!not )covered (?:by|in) #(\d+)(?!\d|'s)/i;

/** The notes in item descriptions that name the item an item duplicates. */
export class DuplicateNotes {
  /**
   * One pair for each item whose note names another item that exists and was
   * filed before it: the task is to find, before filing, an item that is
   * already filed, so a note that names a later item ("superseded by" a newer
   * one) gives no pair, as CQADupStack marks the later question a duplicate of
   * the earlier one. Ids grow with filing, so an earlier item has a smaller
   * id. The query is the item's title, as BEIR's CQADupStack asks with a
   * duplicate's title: the description holds the close notes ("merged into
   * #4515"), written after the item was filed, that name or describe the
   * answer. The query id is the item's id, so a scorer can drop the item
   * itself from a run, as BEIR's ignore_identical_ids does.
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
