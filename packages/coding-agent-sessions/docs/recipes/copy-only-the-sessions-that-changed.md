# Recipe: Copy only the sessions that changed

**Use case.** A coding agent writes a transcript for each session, and adds steps to it while the session runs. You copy the sessions into a SQLite warehouse, and you copy them again on a schedule. A store can hold thousands of sessions, and most of them do not change between two copies. A copy that reads each transcript again does the same work each time. `CodingAgentSessionsSource` reads a session again only when its fingerprint changed, so a copy loads only the changed sessions. The words session, transcript, fingerprint and change time have the meanings of the glossary in [CONTEXT.md](../../CONTEXT.md).

**What you need.** A Claude Code store: a folder with a `projects/` folder, as `ClaudeCodeStore` of `@deepagents/trajectory` reads it. An elt `Pipeline` that copies the three streams of the source into a SQLite file.

## The steps

1. Make a `CodingAgentSessionsSource` over a `ClaudeCodeStore` with the root of the store.
2. Apply `warehouse` to the SQLite file once, before the first copy.
3. Give the pipeline one `Copy` for each stream of the source, with `syncMode: 'incremental'` and `destinationSyncMode: 'append_dedup'`.
4. Run the pipeline each time you want a new copy. Keep the same SQLite file: it holds the state of each copy.

## The program

The program writes a store with two sessions into a temporary folder. Session A has a subagent, session B has none. The program copies the store, copies it again with no change, adds a step to the transcript of session B, and then adds a step to the transcript of session A's subagent. After each copy, it prints the rows that each stream wrote. At the end it prints the `steps` table.

Run it from a folder outside the packages, with the workspace's `node_modules` linked into it. The condition `@agent-backlog/source` makes the `@agent-backlog/coding-agent-sessions` import read the package's source, so the program needs no build:

```sh
node --conditions=@agent-backlog/source copy-again.ts
```

```ts title="copy-again.ts"
import {
  appendFile,
  mkdir,
  mkdtempDisposable,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { ClaudeCodeStore } from '@deepagents/trajectory';
import { Connection, Copy, Pipeline } from '@eltjs/elt';
import {
  SQLiteDestination,
  SQLiteSyncHistory,
  warehouse,
} from '@eltjs/elt-sqlite';
import { SemaphoreSlim } from '@zukhruf/async';
import { open } from '@zukhruf/sqlite-open';

import { CodingAgentSessionsSource } from '@agent-backlog/coding-agent-sessions';

// One line of a Claude Code transcript: a prompt or an answer.
function transcriptLine(
  sessionId: string,
  at: Date,
  role: 'user' | 'assistant',
  text: string,
  more: Record<string, unknown> = {},
) {
  const message =
    role === 'user'
      ? { role, content: text }
      : {
          model: 'claude-opus-5-5',
          id: `msg-${text}`,
          type: 'message',
          role,
          content: [{ type: 'text', text }],
          stop_reason: 'end_turn',
        };
  return JSON.stringify({
    parentUuid: null,
    isSidechain: false,
    type: role,
    message,
    uuid: `u-${text}`,
    timestamp: at.toISOString(),
    userType: 'external',
    entrypoint: 'cli',
    cwd: '/work',
    sessionId,
    version: '2.1.332',
    ...more,
  });
}

// Writes the lines to a transcript, and sets its change time to `at`.
async function write(path: string, lines: string[], at: Date) {
  await mkdir(dirname(path), { recursive: true });
  await appendFile(path, lines.map((line) => `${line}\n`).join(''));
  await utimes(path, at, at);
}

await using root = await mkdtempDisposable(join(tmpdir(), 'claude-'));
const at = new Date('2026-12-01T09:00:00.000Z');
const later = new Date('2026-12-01T09:05:00.000Z');
const latest = new Date('2026-12-01T09:10:00.000Z');

// Session A, with a subagent. Session B, with no subagent.
const a = '7f1c2a90-0000-4000-8000-0000000000a1';
const b = '7f1c2a90-0000-4000-8000-0000000000b2';
const project = join(root.path, 'projects', '-work');
const subagent = join(project, a, 'subagents', 'agent-a1b2c3.jsonl');
const sidechain = { isSidechain: true, agentId: 'a1b2c3' };
await write(
  join(project, `${a}.jsonl`),
  [
    transcriptLine(a, at, 'user', 'explore the repo'),
    transcriptLine(a, at, 'assistant', 'done'),
  ],
  at,
);
await write(
  subagent,
  [
    transcriptLine(a, at, 'user', 'map the repo', sidechain),
    transcriptLine(a, at, 'assistant', 'two packages', sidechain),
  ],
  at,
);
await writeFile(
  join(project, a, 'subagents', 'agent-a1b2c3.meta.json'),
  JSON.stringify({ agentType: 'Explore' }),
);
await write(
  join(project, `${b}.jsonl`),
  [
    transcriptLine(b, at, 'user', 'say hi'),
    transcriptLine(b, at, 'assistant', 'hi'),
  ],
  at,
);

// The pipeline copies each stream into a table of the same name.
const source = new CodingAgentSessionsSource({
  store: new ClaudeCodeStore({ root: root.path }),
});
const path = join(root.path, 'sessions.sqlite');
{
  using database = open(path);
  warehouse.apply(database, { rows: 'keep' });
}
const destination = new SQLiteDestination({ path });
const pipeline = new Pipeline({
  clock: globalThis,
  history: new SQLiteSyncHistory(),
  connections: [
    new Connection({
      name: 'coding-agent-sessions',
      source,
      destination,
      steps: [
        new Copy(source.sessions, destination.table('sessions'), {
          id: 'sessions',
          syncMode: 'incremental',
          destinationSyncMode: 'append_dedup',
        }),
        new Copy(source.steps, destination.table('steps'), {
          id: 'steps',
          syncMode: 'incremental',
          destinationSyncMode: 'append_dedup',
        }),
        new Copy(source.toolCalls, destination.table('tool_calls'), {
          id: 'tool_calls',
          syncMode: 'incremental',
          destinationSyncMode: 'append_dedup',
        }),
      ],
    }),
  ],
  admission: new SemaphoreSlim(1),
});

async function run(title: string) {
  const counts = (await pipeline.run()).map(
    ({ copy, count }) => `${copy.from.name} ${count}`,
  );
  console.log(`${title}: ${counts.join(', ')}`);
}

await run('First copy');
await run('Copy with no change');

await write(
  join(project, `${b}.jsonl`),
  [transcriptLine(b, later, 'user', 'and bye')],
  later,
);
await run('Copy after a new step in session B');

await write(
  subagent,
  [transcriptLine(a, latest, 'user', 'and tests', sidechain)],
  latest,
);
await run("Copy after a new step in session A's subagent");

// The steps table: each row once, with the new steps beside the old ones.
using database = open(path, { readOnly: true });
const names = new Map([
  [a, 'A'],
  [b, 'B'],
]);
const steps = database
  .prepare(
    'select session_id, trajectory_id, step_id, message from steps order by session_id, trajectory_id, step_id',
  )
  .all();
for (const { session_id, trajectory_id, step_id, message } of steps) {
  const trajectory = trajectory_id === session_id ? 'main' : trajectory_id;
  console.log(
    `${names.get(String(session_id))} ${trajectory} ${step_id}: ${message}`,
  );
}
```

Output:

```
First copy: sessions 2, steps 6, tool_calls 0
Copy with no change: sessions 0, steps 0, tool_calls 0
Copy after a new step in session B: sessions 1, steps 1, tool_calls 0
Copy after a new step in session A's subagent: sessions 1, steps 1, tool_calls 0
A main 1: explore the repo
A main 2: done
A agent-a1b2c3 1: map the repo
A agent-a1b2c3 2: two packages
A agent-a1b2c3 3: and tests
B main 1: say hi
B main 2: hi
B main 3: and bye
```

## What the output shows

- The first copy reads each session. It writes one `sessions` row for each session, and one `steps` row for each step of a main transcript and of a subagent's transcript.
- The copy with no change writes nothing. No change time changed, so no fingerprint changed, and the source reads no transcript (test "a second pass over unchanged transcripts writes nothing, and an appended step loads alone with its session" in `src/coding-agent-sessions.test.ts`).
- The new step in session B makes the copy read session B again, and not session A. Each stream writes only its new or changed rows: the `sessions` row of B, with its new change time, and the new step. The two old steps of B did not change, so the stream does not write them again.
- The new step in the subagent's transcript changes session A too. The change time of a session is the newest file time of all its transcripts, the subagents' transcripts too (18b70d0, #9268).
- The `steps` table holds each step once. The steps of a subagent have the `trajectory_id` `agent-<id>`, and their own `step_id` that counts from 1.

## Things to know

- **Each copy lists every session of the store.** The listing reads no transcript content: on 2026-12-20, listing 19,941 sessions took 341-389 ms (#9411). Only the read of a transcript is skipped.
- **A new release of `@deepagents/trajectory` reads every session again.** The release is part of the fingerprint, because a new release can decode the same transcript to other rows. See [Copy only the changed sessions](../../README.md#copy-only-the-changed-sessions) in the README.
- **A session keeps its rows after its transcript leaves the store.** The streams declare no deletions, so the next copy writes and deletes nothing. See [Keep the rows of a removed session](../../README.md#keep-the-rows-of-a-removed-session).
- **A session that holds no step yet has no rows.** The source skips its transcript, and the stream does not fail (`readTrajectory` in `src/coding-agent-sessions-source.ts`).
