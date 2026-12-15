import type { DatabaseSync } from 'node:sqlite';

/**
 * Freezes the database clock, the clock of every stored timestamp
 * (ConditionRepository.nowMs): agent-backlog reads it only as
 * `unixepoch('subsec')`, which this connection's own function replaces.
 */
export function freezeClock(database: DatabaseSync, nowMs: number): void {
  const seconds = nowMs / 1000;
  if (Math.trunc(seconds * 1000) !== nowMs) {
    throw new Error(`${nowMs} ms has no exact unixepoch('subsec') value.`);
  }
  database.function('unixepoch', { varargs: true }, (...args) => {
    if (args.length !== 1 || args[0] !== 'subsec') {
      throw new Error(
        `The frozen clock answers only unixepoch('subsec'); got ${JSON.stringify(args)}`,
      );
    }
    return seconds;
  });
}
