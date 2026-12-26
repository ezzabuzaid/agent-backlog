# Recipe: Build the bronze layer of a dataset

**Use case.** A new evaluation dataset starts from its sources: the Claude Code sessions, and the database of an app such as the backlog. Bronze is the first layer. It holds the source's rows as they were copied, and silver and gold read only from it ([docs/dataset-framework.md](../../../../../docs/dataset-framework.md)). You copy each source into bronze once, then copy again on each build. Without a plan for each stream, a copy reads every row again, or deletes rows that the open release still needs. The words bronze, silver, gold, release and asset have the meanings of the glossary in [GLOSSARY.md](https://github.com/ezzabuzaid/capricious/blob/main/packages/datasets/GLOSSARY.md) of `@capricious/datasets`.

**What you need.** [`@capricious/datasets`](https://github.com/ezzabuzaid/capricious/tree/main/packages/datasets) exports nothing for bronze, so the program composes the elt packages and the sessions source:

- `@eltjs/elt`: `Pipeline`, `Connection` and `Copy`.
- `@eltjs/elt-sqlite`: `SQLiteDestination`, `SQLiteSyncHistory` and `warehouse`.
- `@eltjs/source-sqlite-database`: `SQLiteSource`, for an app's SQLite database.
- `@agent-backlog/coding-agent-sessions`: `CodingAgentSessionsSource`, over a `ClaudeCodeStore` of `@deepagents/trajectory`.

## The steps

1. Put the bronze declarations in the project's `src/bronze/` folder ([docs/dataset-framework.md](../../../../../docs/dataset-framework.md), ruling of 2026-12-18).
2. Put every layer in one file, `warehouse.sqlite`: bronze's copies are its `raw_*` tables, and silver and gold its `silver_*` and `gold_*` tables ([docs/dataset-framework.md](../../../../../docs/dataset-framework.md), ruling of 2026-12-21). `destination.ts` builds the one `SQLiteDestination` of that file.
3. Write one file for each origin of rows, and default-export its `Connection`: a `CodingAgentSessionsSource` for the sessions, a `SQLiteSource` for an app's database. The working examples are [coding-agent-sessions.ts](../../src/bronze/coding-agent-sessions.ts) and [agent-backlog.ts](../../src/bronze/agent-backlog.ts).
4. Write each step as its own `new Copy` into a table of the stream's name. A stream with a key gets `syncMode: 'incremental'`, `destinationSyncMode: 'append_dedup'` and an `id`, which names its checkpoint. A stream with no key takes `Copy`'s own defaults, a full read that overwrites. Do not wrap `Copy`, `Connection` or `Pipeline` in a function (Ezz, 2026-12-22).
5. Write no `Pipeline` in the project: `capricious-datasets build` makes it from the files of `src/`, once the project has a dataset in `src/gold/`. It applies `warehouse` to the file with `{ rows: 'keep' }`, discovers the streams of each source, so a `Copy` needs only the name of its stream, and runs each copy. Keep the same file: it holds the state of each copy.
6. To run bronze alone, before there is a dataset, write a `Pipeline` by hand in a scratch folder, as the program below does.

## The program

The script writes two sources into its working folder: a Claude Code store with one session, and an app's SQLite database with a keyed table `items` and a table `events` with no key. It runs the pipeline, which copies both sources into `output/warehouse.sqlite`. Then it adds a step to the session, adds an item, removes an item, adds two events, and runs the pipeline again. It prints what each copy wrote and deleted, then the rows of each bronze table.

Run it from an empty folder outside the packages, with the workspace's `node_modules` linked into it. The condition `@agent-backlog/source` makes the `@agent-backlog/coding-agent-sessions` import read the package's source, so the program needs no build:

```sh
node --conditions=@agent-backlog/source main.ts
```

```ts title="destination.ts"
import { SQLiteDestination } from '@eltjs/elt-sqlite';

export const destination = new SQLiteDestination({
  path: 'output/warehouse.sqlite',
});
```

```ts title="bronze/coding-agent-sessions.ts"
import { ClaudeCodeStore } from '@deepagents/trajectory';
import { Connection, Copy } from '@eltjs/elt';

import { CodingAgentSessionsSource } from '@agent-backlog/coding-agent-sessions';

import { destination } from '../destination.ts';

const source = new CodingAgentSessionsSource({
  store: new ClaudeCodeStore({ root: 'claude' }),
});

export default new Connection({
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
});
```

```ts title="bronze/app.ts"
import { Connection, Copy } from '@eltjs/elt';
import { SQLiteSource } from '@eltjs/source-sqlite-database/sqlite-source';

import { destination } from '../destination.ts';

export default new Connection({
  name: 'app',
  source: new SQLiteSource({ path: 'app.sqlite', name: 'app' }),
  destination,
  steps: [
    // items has a key, so a copy reads its changes.
    new Copy({ name: 'items' }, destination.table('items'), {
      id: 'items',
      syncMode: 'incremental',
      destinationSyncMode: 'append_dedup',
    }),
    // events has no key, so each copy reads it in full and overwrites.
    new Copy({ name: 'events' }, destination.table('events')),
  ],
});
```

```ts title="pipeline.ts"
import { Pipeline } from '@eltjs/elt';
import { SQLiteSyncHistory } from '@eltjs/elt-sqlite';
import { SemaphoreSlim } from '@zukhruf/async';

import app from './bronze/app.ts';
import codingAgentSessions from './bronze/coding-agent-sessions.ts';

export default new Pipeline({
  clock: globalThis,
  history: new SQLiteSyncHistory(),
  connections: [codingAgentSessions, app],
  admission: new SemaphoreSlim(1),
});
```

```ts title="main.ts"
import { appendFile, mkdir, utimes } from 'node:fs/promises';

import { warehouse } from '@eltjs/elt-sqlite';
import { open } from '@zukhruf/sqlite-open';

import { destination } from './destination.ts';
import pipeline from './pipeline.ts';

// One line of a Claude Code transcript: a prompt or an answer.
function transcriptLine(at: Date, role: 'user' | 'assistant', text: string) {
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
  return `${JSON.stringify({
    parentUuid: null,
    isSidechain: false,
    type: role,
    message,
    uuid: `u-${text}`,
    timestamp: at.toISOString(),
    userType: 'external',
    entrypoint: 'cli',
    cwd: '/work',
    sessionId: '7f1c2a90-0000-4000-8000-0000000000a1',
    version: '2.1.332',
  })}\n`;
}

async function run(title: string) {
  console.log(`${title}:`);
  for (const { copy, count, deleted } of await pipeline.run())
    console.log(
      `  ${copy.from.name} (${copy.modes.syncMode}): written ${count}, deleted ${deleted}`,
    );
}

// Source 1: a Claude Code store with one session.
const transcript =
  'claude/projects/-work/7f1c2a90-0000-4000-8000-0000000000a1.jsonl';
const at = new Date('2026-12-01T09:00:00.000Z');
await mkdir('claude/projects/-work', { recursive: true });
await appendFile(
  transcript,
  transcriptLine(at, 'user', 'find the flaky test') +
    transcriptLine(at, 'assistant', 'it is the clock test'),
);
await utimes(transcript, at, at);

// Source 2: an app's SQLite database.
using app = open('app.sqlite');
app.exec(`
  create table items (id integer primary key, title text not null);
  create table events (item_id integer, action text);
  insert into items values (1, 'Fix the flaky test'), (2, 'Write the card');
  insert into events values (1, 'add'), (2, 'add');
`);

// One file holds every layer. Apply `warehouse` before each run.
await mkdir('output', { recursive: true });
{
  using database = open(destination.path);
  warehouse.apply(database, { rows: 'keep' });
}

await run('First copy');

// A new step in the session, a new item, a removed item, and two new events.
const later = new Date('2026-12-01T09:05:00.000Z');
await appendFile(transcript, transcriptLine(later, 'user', 'and fix it'));
await utimes(transcript, later, later);
app.exec(`
  insert into items values (3, 'Publish the release');
  delete from items where id = 2;
  insert into events values (3, 'add'), (2, 'remove');
`);

await run('Second copy');

using database = open(destination.path, { readOnly: true });
for (const { to } of pipeline.connections.flatMap(({ steps }) => steps)) {
  const row = database.prepare(`select count(*) as n from "${to.name}"`).get();
  console.log(`bronze ${to.name}: ${String(row?.n)} rows`);
}
```

Output:

```
First copy:
  sessions (incremental): written 1, deleted 0
  steps (incremental): written 2, deleted 0
  tool_calls (incremental): written 0, deleted 0
  items (incremental): written 2, deleted 0
  events (full_refresh): written 2, deleted 0
Second copy:
  sessions (incremental): written 1, deleted 0
  steps (incremental): written 1, deleted 0
  tool_calls (incremental): written 0, deleted 0
  items (incremental): written 1, deleted 1
  events (full_refresh): written 4, deleted 0
bronze sessions: 1 rows
bronze steps: 3 rows
bronze tool_calls: 0 rows
bronze items: 2 rows
bronze events: 4 rows
```

## What the output shows

- The first copy reads each source in full. It writes one `sessions` row, one `steps` row for each step of the transcript, and each row of `items` and `events`.
- The second copy of the session writes only the changed session and its new step. The old steps did not change, so the stream does not write them again. See [Copy only the sessions that changed](../../../../../packages/coding-agent-sessions/docs/recipes/copy-only-the-sessions-that-changed.md).
- `items` has a key, so `SQLiteSource` gives it a snapshot stream: the second copy writes the new item and deletes the removed one. Bronze keeps 2 items, not 3. This is the one place where bronze deletes a row (see "Things to know").
- `events` has no key, so each copy reads the table in full and overwrites the bronze table: the second copy writes all 4 rows again.

## Things to know

- **Bronze never deletes a row.** The sessions streams declare no deletions, so a session keeps its rows after its transcript leaves the store ([docs/dataset-framework.md](../../../../../docs/dataset-framework.md), ruling of 2026-12-18; [coding-agent-sessions README](../../../../../packages/coding-agent-sessions/README.md#keep-the-rows-of-a-removed-session)).
- **The backlog copy is the exception, until elt #9443.** `SQLiteSource` keys `backlog_items` by `id` and passes deletions on, so bronze holds each item's newest version and drops a removed item (#9440, 7992116; the second copy above keeps 2 items, not 3). elt #9443 makes a copy keep every version of a row.
- **A copy again reads only the changed sessions.** On the real store, the first copy took about 28 minutes and later copies about 1 minute (`npx nx run eval-dataset-builder:draft` in [docs/dataset-framework.md](../../../../../docs/dataset-framework.md)).
- **You can reset bronze with no one's go.** Bronze is rebuilt from the Claude Code transcripts, and every later layer from bronze, so you can drop bronze's `raw_*` tables and copy again ([docs/dataset-framework.md](../../../../../docs/dataset-framework.md), ruling of 2026-12-19).
- **Bronze needs no freshness or reconciliation checks.** A query's release is the first release whose build saw it, so a query that reaches bronze late goes into the next open release, and a closed release never changes (ruling of 2026-12-21, 2466d42). See [How a query gets its release](https://github.com/ezzabuzaid/capricious/blob/main/packages/datasets/docs/concepts/how-a-query-gets-its-release.md).
- **A table that the pipeline reads must be loaded by a copy of the same pipeline.** elt reads only a table that a copy of the same pipeline loads, so a pipeline whose derived tables read bronze runs the bronze connections too ([apps/eval/dataset-builder/src/pipeline.ts](../../src/pipeline.ts)).
