import { ClaudeCodeStore } from '@deepagents/trajectory';
import { Connection, Copy, type Stream } from '@eltjs/elt';
import type { SQLiteDestination, SQLiteTable } from '@eltjs/elt-sqlite';
import { SQLiteSource } from '@eltjs/source-sqlite-database/sqlite-source';

import { getBacklogDatabasePath } from '@agent-backlog/backlog-store';
import { CodingAgentSessionsSource } from '@agent-backlog/coding-agent-sessions';

import { openDestination } from '../destination.ts';

export type Bronze = {
  readonly destination: SQLiteDestination;
  /** Copies the Claude Code transcripts. */
  readonly connection: Connection<SQLiteTable>;
  /** Copies the backlog store. */
  readonly backlog: Connection<SQLiteTable>;
  /** Each table of bronze by the name of the stream it copies. */
  readonly tables: ReadonlyMap<string, SQLiteTable>;
};

/**
 * The file at `path` and the connections that copy the transcripts under
 * `root` and this machine's backlog store into it. A pipeline whose derived
 * datasets read a bronze table runs the connection that loads it, since elt
 * reads only a table that a copy of the same pipeline loads.
 */
export async function openBronze({
  root,
  path,
}: {
  root: string;
  path: string;
}): Promise<Bronze> {
  const sessions = new CodingAgentSessionsSource({
    store: new ClaudeCodeStore({ root }),
  });
  const items = new SQLiteSource({
    path: getBacklogDatabasePath(),
    name: 'agent-backlog',
  });
  const catalog = await items.discover({
    signal: new AbortController().signal,
  });
  const destination = await openDestination(path);
  // A keyed table is a snapshot stream that emits deletes; a table with no
  // key can only be read in full.
  const copy = (stream: Stream) =>
    new Copy(
      stream,
      destination.table(stream.name),
      stream.supportedSyncModes.includes('incremental')
        ? {
            id: stream.name,
            syncMode: 'incremental',
            destinationSyncMode: 'append_dedup',
          }
        : {
            id: stream.name,
            syncMode: 'full_refresh',
            destinationSyncMode: 'overwrite',
          },
    );
  const connection = new Connection({
    name: 'coding-agent-sessions',
    source: sessions,
    destination,
    steps: [sessions.sessions, sessions.steps, sessions.toolCalls].map(copy),
  });
  const backlogConnection = new Connection({
    name: 'agent-backlog',
    source: items,
    destination,
    steps: ['backlog_items', 'item_events', 'backlog_item_tombstones']
      .map((name) => catalog.get(name))
      .map(copy),
  });
  const tables = new Map(
    [...connection.steps, ...backlogConnection.steps].map(({ from, to }) => [
      from.name,
      to,
    ]),
  );
  return { destination, connection, backlog: backlogConnection, tables };
}
