import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ClaudeCodeStore } from '@deepagents/trajectory';
import { Connection, Copy, Pipeline } from '@eltjs/elt';
import {
  SQLiteDestination,
  SQLiteSyncHistory,
  warehouse,
} from '@eltjs/elt-sqlite';
import { SemaphoreSlim } from '@zukhruf/async';
import { open } from '@zukhruf/sqlite-open';
import { z } from 'zod';

import { CodingAgentSessionsSource } from '@agent-backlog/coding-agent-sessions';

// Git-ignored; move it, never delete it: the transcripts it copied may be gone.
export const bronzePath = fileURLToPath(
  new URL('../../output/raw/bronze.sqlite', import.meta.url),
);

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
  const source = new CodingAgentSessionsSource({
    store: new ClaudeCodeStore({ root }),
  });
  // Private transcripts.
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const destination = new SQLiteDestination({ path });
  {
    using database = open(path);
    warehouse.apply(database, { rows: 'keep' });
  }
  const pipeline = new Pipeline({
    clock: globalThis,
    history: new SQLiteSyncHistory(),
    connections: [
      new Connection({
        name: 'coding-agent-sessions',
        source,
        destination,
        steps: [source.sessions, source.steps, source.toolCalls].map(
          (stream) =>
            new Copy(stream, destination.table(stream.name), {
              id: stream.name,
              syncMode: 'incremental',
              destinationSyncMode: 'append_dedup',
            }),
        ),
      }),
    ],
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
