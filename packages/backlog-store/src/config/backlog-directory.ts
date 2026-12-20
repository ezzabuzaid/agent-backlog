import { homedir } from 'node:os';
import { join } from 'node:path';

export function getBacklogDirectory(): string {
  return join(homedir(), '.agent-backlog');
}

/** The store's database file in `directory`; opens nothing. */
export function getBacklogDatabasePath(
  directory: string = getBacklogDirectory(),
): string {
  return join(directory, 'backlog.sqlite');
}
