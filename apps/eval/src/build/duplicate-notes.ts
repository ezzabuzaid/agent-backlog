import type { Item, Pair } from './backlog.ts';

/**
 * The note in an item's description that names the item it duplicates, as
 * the research notes' pairs.ts finds them.
 */
const DUPLICATE_NOTE =
  /duplicates? (?:of )?#(\d+)|dup(?:licate)? of #(\d+)|same as #(\d+)|supersed(?:es|ed by) #(\d+)/i;

/** The notes in item descriptions that name the item an item duplicates. */
export class DuplicateNotes {
  /**
   * One pair for each item whose note names another item that exists. The
   * query is the item's title, as BEIR's CQADupStack asks with a duplicate's
   * title: the description holds the close notes ("merged into #4515"),
   * written after the item was filed, that name or describe the answer. The
   * query id is the item's id, so a scorer can drop the item itself from a
   * run, as BEIR's ignore_identical_ids does.
   */
  pairs(items: readonly Item[]): Pair[] {
    const ids = new Set(items.map(({ id }) => id));
    return items.flatMap(({ id, title, description }) => {
      const named = Number(
        DUPLICATE_NOTE.exec(description)?.slice(1).find(Boolean),
      );
      if (named === id || !ids.has(named)) return [];
      return [{ queryId: String(id), query: title, answer: named }];
    });
  }
}
