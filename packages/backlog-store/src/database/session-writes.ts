import type { DatabaseSync } from 'node:sqlite';

import type { SessionWrite } from '@agent-backlog/backlog';

/**
 * Records a write of an item as an event of the session that made it, when a
 * session made it. Callers run it in the write's own transaction, after the
 * change, so no write lands without its event.
 */
export function recordSessionWrite(
  database: DatabaseSync,
  itemId: number,
  by: SessionWrite | undefined,
): void {
  if (by === undefined) return;
  database
    .prepare(
      'INSERT INTO item_events (item_id, session, action) VALUES (?, ?, ?)',
    )
    .run(itemId, by.session, by.action);
}
