import type { DatabaseSync } from 'node:sqlite';

import {
  SQLITE_CONSTRAINT_CHECK,
  SQLITE_CONSTRAINT_FOREIGNKEY,
  sqliteResultCode,
} from '@zukhruf/sqlite-open';

import {
  BacklogItemNotFoundError,
  CompletedIntoCycleError,
  type CompletedIntoInput,
  CompletedIntoItselfError,
} from '@agent-backlog/backlog';

import { readNumber } from './rows.ts';

/**
 * The links from a done item to the item it was completed into (ADR 0006).
 * Callers run each write in the transaction of the item's own write.
 */
export class CompletedIntoRepository {
  readonly #database: DatabaseSync;

  constructor(database: DatabaseSync) {
    this.#database = database;
  }

  /**
   * Writes the link of a done item, or replaces it; false when the item has
   * the same link already.
   */
  record(itemId: number, into: CompletedIntoInput): boolean {
    this.#refuseCycle(itemId, into.itemId);
    try {
      const { changes } = this.#database
        .prepare(
          `INSERT INTO completed_into (item_id, kind, into_item_id)
           VALUES (?, ?, ?)
           ON CONFLICT (item_id) DO UPDATE SET
             kind = excluded.kind,
             into_item_id = excluded.into_item_id,
             recorded_at_ms = excluded.recorded_at_ms
           WHERE (completed_into.kind, completed_into.into_item_id)
             IS NOT (excluded.kind, excluded.into_item_id)`,
        )
        .run(itemId, into.kind, into.itemId);
      return Number(changes) > 0;
    } catch (error) {
      switch (sqliteResultCode(error)?.extendedCode) {
        case SQLITE_CONSTRAINT_CHECK:
          throw new CompletedIntoItselfError(itemId);
        case SQLITE_CONSTRAINT_FOREIGNKEY:
          throw new BacklogItemNotFoundError(into.itemId);
        default:
          throw error;
      }
    }
  }

  delete(itemId: number): void {
    this.#database
      .prepare('DELETE FROM completed_into WHERE item_id = ?')
      .run(itemId);
  }

  /** The ids of the items that were completed into item `id`, in their order. */
  itemsCompletedInto(id: number): number[] {
    return this.#database
      .prepare(
        `SELECT item_id FROM completed_into
         WHERE into_item_id = ? ORDER BY item_id`,
      )
      .all(id)
      .map((row) => readNumber(row, 'item_id'));
  }

  /**
   * No constraint sees a cycle, which spans several rows, so this follows the
   * links before the write. It starts after `intoItemId`: an item into itself
   * is no cycle, and the CHECK of the table refuses it. The set also ends the
   * walk in a cycle that was written into the file by hand.
   */
  #refuseCycle(itemId: number, intoItemId: number): void {
    const between = new Set<number>();
    let reached = this.#intoItemId(intoItemId);
    while (reached !== undefined && !between.has(reached)) {
      if (reached === itemId) {
        throw new CompletedIntoCycleError(itemId, intoItemId, [...between]);
      }
      between.add(reached);
      reached = this.#intoItemId(reached);
    }
  }

  #intoItemId(itemId: number): number | undefined {
    const row = this.#database
      .prepare('SELECT into_item_id FROM completed_into WHERE item_id = ?')
      .get(itemId);
    return row && readNumber(row, 'into_item_id');
  }
}
