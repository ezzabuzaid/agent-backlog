import { fileURLToPath } from 'node:url';

import { ClaudeCodeStore } from '@deepagents/trajectory';
import { Connection, Copy, Pipeline } from '@eltjs/elt';
import {
  type SQLiteDestination,
  SQLiteSyncHistory,
  type SQLiteTable,
} from '@eltjs/elt-sqlite';
import { SemaphoreSlim } from '@zukhruf/async';
import { open } from '@zukhruf/sqlite-open';
import { z } from 'zod';

import { CodingAgentSessionsSource } from '@agent-backlog/coding-agent-sessions';

import { openDestination } from '../destination.ts';

// Git-ignored; move it, never delete it: the transcripts it copied may be gone.
export const bronzePath = fileURLToPath(
  new URL('../../output/raw/bronze.sqlite', import.meta.url),
);

export type Bronze = {
  readonly destination: SQLiteDestination;
  readonly connection: Connection<SQLiteTable>;
  /** Each table of bronze by the name of the stream it copies. */
  readonly tables: ReadonlyMap<string, SQLiteTable>;
};

/**
 * Bronze's file and the connection that copies the transcripts under `root`
 * into it. A pipeline whose derived datasets read bronze runs this connection,
 * since elt reads only a table that a copy of the same pipeline loads.
 */
export async function openBronze({
  root,
  path,
}: {
  root: string;
  path: string;
}): Promise<Bronze> {
  const source = new CodingAgentSessionsSource({
    store: new ClaudeCodeStore({ root }),
  });
  const destination = await openDestination(path);
  const steps = [source.sessions, source.steps, source.toolCalls].map(
    (stream) =>
      new Copy(stream, destination.table(stream.name), {
        id: stream.name,
        syncMode: 'incremental',
        destinationSyncMode: 'append_dedup',
      }),
  );
  const tables = new Map(steps.map(({ from, to }) => [from.name, to]));
  const connection = new Connection({
    name: 'coding-agent-sessions',
    source,
    destination,
    steps,
  });
  return { destination, connection, tables };
}

export type StreamCount = {
  readonly stream: string;
  readonly written: number;
  readonly deleted: number;
  readonly rows: number;
};

export async function extract({
  root,
  path,
}: {
  root: string;
  path: string;
}): Promise<StreamCount[]> {
  const { connection } = await openBronze({ root, path });
  const pipeline = new Pipeline({
    clock: globalThis,
    history: new SQLiteSyncHistory(),
    connections: [connection],
    admission: new SemaphoreSlim(1),
  });
  const results = await pipeline.run();
  using database = open(path, { readOnly: true });
  return results.map(({ copy, count, deleted }) => {
    const { n } = z
      .object({ n: z.number() })
      .parse(
        database.prepare(`select count(*) as n from "${copy.to.name}"`).get(),
      );
    return { stream: copy.from.name, written: count, deleted, rows: n };
  });
}
