import { mkdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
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

// The bronze layer of ADR 0001: git-ignored like output/cache, so move it,
// never delete it; the transcripts it copied may be gone.
export const bronzePath = fileURLToPath(
  new URL('../../output/raw/bronze.sqlite', import.meta.url),
);

// Claude Code deletes a transcript `cleanupPeriodDays` after its last change;
// "The default is 30 days and the minimum is 1"
// (https://code.claude.com/docs/en/claude-directory, Application data;
// Claude Code 2.1.351 says "cleanupPeriodDays (30 days by default)").
const claudeCodeDefaultRetentionDays = 30;

const userSettings = z.object({
  cleanupPeriodDays: z.number().int().min(1).optional(),
});

// The retention that Claude Code's user settings file under `root` sets.
async function retentionDays(root: string): Promise<number> {
  let text: string;
  try {
    text = await readFile(join(root, 'settings.json'), 'utf8');
  } catch (error) {
    if (Error.isError(error) && 'code' in error && error.code === 'ENOENT')
      return claudeCodeDefaultRetentionDays;
    throw error;
  }
  return (
    userSettings.parse(JSON.parse(text)).cleanupPeriodDays ??
    claudeCodeDefaultRetentionDays
  );
}

export type StreamCount = {
  readonly stream: string;
  // Rows this run wrote and deleted.
  readonly written: number;
  readonly deleted: number;
  // Rows the file holds after the run.
  readonly rows: number;
};

// Copies the sessions, steps and tool calls of the Claude Code store at
// `root` into the SQLite file at `path`. A session whose transcript did not
// change since the last run is not read again, so a run with no new
// transcripts writes no row.
export async function extract({
  root,
  path,
}: {
  root: string;
  path: string;
}): Promise<StreamCount[]> {
  const source = new CodingAgentSessionsSource({
    store: new ClaudeCodeStore({ root }),
    retentionDays: await retentionDays(root),
  });
  // The file holds the agent's private transcripts.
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
