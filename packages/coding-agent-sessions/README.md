# @agent-backlog/coding-agent-sessions

An [elt](https://github.com/ezzabuzaid/elt) source that copies the sessions of a coding agent into a warehouse. `CodingAgentSessionsSource` reads a `@deepagents/trajectory` store and gives three streams: `sessions`, `steps` and `tool_calls`. Each session is one group, so a copy reads again only the sessions whose transcripts changed. The streams declare no deletions: a session keeps its rows after its transcript leaves the store.

The package is the bronze source of the agent-backlog search dataset. The standing guide is [docs/dataset-framework.md](../../docs/dataset-framework.md). The package moves to [littlebit](https://github.com/ezzabuzaid/littlebit) when littlebit publishes its packages to npm (the ruling of 2026-12-18 in docs/dataset-framework.md, #9370).

The words in these documents have one meaning each. See the glossary in [CONTEXT.md](./CONTEXT.md). The words bronze, silver and gold have the meanings of the glossary in [packages/datasets/GLOSSARY.md](../datasets/GLOSSARY.md).

## Use it

The package is private. A project of this workspace adds it to its `dependencies`, as `apps/eval/dataset-builder` does:

```json
{
  "dependencies": {
    "@agent-backlog/coding-agent-sessions": "^0.1.0",
    "@deepagents/trajectory": "7.124.1",
    "@eltjs/elt": "0.24.41",
    "@eltjs/elt-sqlite": "0.24.41",
    "@zukhruf/async": "0.8.687",
    "@zukhruf/sqlite-open": "0.8.687"
  }
}
```

This program copies the sessions of a Claude Code store into `sessions.sqlite`. The store is the folder that the first argument names, or `~/.claude` when there is no argument:

```ts title="use-it.ts"
import { homedir } from 'node:os';
import { join } from 'node:path';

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

const source = new CodingAgentSessionsSource({
  store: new ClaudeCodeStore({
    root: process.argv[2] ?? join(homedir(), '.claude'),
  }),
});

const path = 'sessions.sqlite';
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

for (const { copy, count, deleted } of await pipeline.run())
  console.log(copy.from.name, { count, deleted });
```

`warehouse.apply` makes elt's own tables in the file before the first load. Each stream gets an incremental copy into a table of the same name, with `append_dedup` on the stream's primary key.

To try the program on a small store, save this transcript as `claude/projects/-work/7f1c2a90-0000-4000-8000-0000000000a1.jsonl`. It holds one session: a prompt, one tool call and its result.

```jsonl
{"parentUuid":null,"isSidechain":false,"type":"user","message":{"role":"user","content":"list the files"},"uuid":"u-1","timestamp":"2026-12-20T08:00:00.000Z","promptSource":"typed","userType":"external","entrypoint":"cli","cwd":"/work","sessionId":"7f1c2a90-0000-4000-8000-0000000000a1","version":"2.1.332"}
{"parentUuid":"u-1","isSidechain":false,"type":"assistant","message":{"model":"claude-opus-5-5","id":"msg-1","type":"message","role":"assistant","content":[{"type":"tool_use","id":"toolu-1","name":"Bash","input":{"command":"ls"}}],"stop_reason":"tool_use"},"requestId":"req-1","uuid":"u-2","timestamp":"2026-12-20T08:00:01.000Z","userType":"external","entrypoint":"cli","cwd":"/work","sessionId":"7f1c2a90-0000-4000-8000-0000000000a1","version":"2.1.332"}
{"parentUuid":"u-2","isSidechain":false,"type":"user","message":{"role":"user","content":[{"tool_use_id":"toolu-1","type":"tool_result","content":"README.md","is_error":false}]},"uuid":"u-3","timestamp":"2026-12-20T08:00:02.000Z","toolUseResult":{"stdout":"README.md"},"userType":"external","entrypoint":"cli","cwd":"/work","sessionId":"7f1c2a90-0000-4000-8000-0000000000a1","version":"2.1.332"}
```

Run the program from a folder with the workspace's `node_modules` linked into it. The condition makes the import of `@agent-backlog/coding-agent-sessions` read the package's source, so the program needs no build:

```sh
node --conditions=@agent-backlog/source use-it.ts claude
```

Output of the first run:

```
sessions { count: 1, deleted: 0 }
steps { count: 2, deleted: 0 }
tool_calls { count: 1, deleted: 0 }
```

A second run over the same transcripts prints a count of 0 for each stream.

## Read the three streams

| Stream       | One row for                                                                   | Primary key                                   |
| ------------ | ----------------------------------------------------------------------------- | --------------------------------------------- |
| `sessions`   | each session: one transcript of a coding agent, with the subagents it started | `session_id`                                  |
| `steps`      | each step of the main transcript and of each subagent                         | `session_id`, `trajectory_id`, `step_id`      |
| `tool_calls` | each tool call of the main transcript and of each subagent, with its result   | `session_id`, `trajectory_id`, `tool_call_id` |

Each field has a description in the stream's JSON schema, in `src/streams/`. Some facts to know:

- `trajectory_id` is the session's own id for its main transcript, and `agent-<id>` for a Claude Code subagent.
- `step_id` counts from 1 in each trajectory, as the `step_id` of [ATIF](https://github.com/harbor-framework/harbor/tree/main/src/harbor/models/trajectories) does. `source` is `user`, `agent` or `system`.
- `message` joins the text parts of a step with a blank line. An image or audio part gives no text.
- `model` is set only on an `agent` step, and is null when the agent records none.
- `cwd` and `headless` come from `Store.sessionInfo`, once for each changed session (56d8fec, #9411). `headless` is true for Claude Code's `sdk-cli` entrypoint (`claude -p`, the Agent SDK). It is null when the session records no entrypoint. On 2026-12-20, the 9 of 19,941 sessions that record none also hold no step, so they have no row.
- A tool call has `status` `returned`, `denied` or `unreturned`. A `denied` call did not run, since a hook, a permission rule or the user refused it, and its `result` is the text that the agent read instead. `@deepagents/trajectory` also counts an interrupted or a skipped call as a denial. Codex and older Claude Code versions record no refusal, so a call that they refused is `returned`. `result` and `is_error` are null exactly on an `unreturned` row: the session stopped or ended before the result came back. elt has no conditional schema, so the status tells which rows hold a result.
- For an output that Claude Code saved to `tool-results/`, `result` holds the `<persisted-output>` preview that the transcript kept, what the agent saw, and `persisted_output` holds the full text that `Store.persistedOutputs` of `@deepagents/trajectory` reads from the saved file. `persisted_output` is null when the output stayed in the transcript, when the saved file is gone, and on an `unreturned` row. A gone file gives no message: elt has no source message for a problem that does not fail the stream.
- All times are UTC to the millisecond.

The tests in `src/coding-agent-sessions.test.ts` show each stream's rows for a session with a subagent, a headless session, a session with returned, failed, denied and unreturned calls, and a session with saved outputs, one of whose files is gone.

## Copy only the changed sessions

Each copy lists every session of the store: on 2026-12-20, listing 19,941 sessions took 341-389 ms, because the Claude Code listing reads no transcript content (#9411). Then each stream reads a session only when its fingerprint changed. The fingerprint is the reader version, the `@deepagents/trajectory` version and the session's change time, which is the newest file time of its transcripts. Thus:

- A new step in a transcript makes the copy read that session again, and no other session. Each stream writes only its new or changed rows: one `sessions` row and one `steps` row for one new step (test "a second pass over unchanged transcripts writes nothing, and an appended step loads alone with its session").
- A subagent's transcript changes its session too.
- A new release of `@deepagents/trajectory` reads every session again, because it can decode the same transcript to other rows.

The source gives one change signal: a period of 60 s. The trajectory store has no change signal of its own.

## Keep the rows of a removed session

The streams declare no deletions. When a transcript leaves the store, its rows stay in each table, and the next copy writes and deletes nothing (test "a transcript removed from the store keeps its sessions, steps and tool calls rows"). Bronze never deletes a row, and Claude Code keeps its sessions for 36500 days (the rulings of 2026-12-18 in [docs/dataset-framework.md](../../docs/dataset-framework.md); fa05a6b).

A session that holds no step yet has no rows. A session that the agent removes during a copy also has no rows in that copy.

## Errors

| Error                                              | When                                                                                                                |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| The file system's error (`ENOENT`, `ENOTDIR`)      | The root of a `ClaudeCodeStore` holds no `projects/` folder.                                                        |
| `TypeError`: "Step N of session X records no time" | A step or a tool call has no time. The source cannot place it, so the stream fails.                                 |
| `SessionReadError` of `@deepagents/trajectory`     | A transcript cannot be read for a reason other than "no step yet" or "removed since the listing". The stream fails. |

## What the package does not do

- **It deletes no row.** Bronze never deletes; see [Keep the rows of a removed session](#keep-the-rows-of-a-removed-session).
- **It does not parse, pair or select.** Bronze copies the source as it is. Choosing columns, parsing and pairing are silver (docs/dataset-framework.md, "Rules for every session").
- **It does not redact.** The rows hold the transcripts' text, secrets too. This is one reason bronze has no backup (the ruling of 2026-12-20 in docs/dataset-framework.md).
- **It copies no memory writes.** The trajectory `Store` reads them, but no stream holds them.

## Who uses it

| Consumer                    | How                                                                                                                                                                                                                                                                   | Record         |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| `apps/eval/dataset-builder` | `src/bronze/coding-agent-sessions.ts` default-exports the `Connection` that builds the source over `new ClaudeCodeStore({ root })` and copies each stream into the project's one SQLite file, `output/warehouse.sqlite` (bronze's `raw_*` tables) with `append_dedup` | c1c39ae, #8990 |

## The same concepts in other systems

| Concept                                   | Other systems                                                                                                                                                                               |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A source of streams, copied incrementally | Airbyte's source and streams, with the [Incremental Sync - Append + Deduped](https://docs.airbyte.com/platform/using-airbyte/core-concepts/sync-modes/incremental-append-deduped) sync mode |
| A step, a trajectory                      | ATIF, Harbor's Agent Trajectory Interchange Format ([harbor src/harbor/models/trajectories](https://github.com/harbor-framework/harbor/tree/main/src/harbor/models/trajectories))           |
| Bronze                                    | Databricks bronze, Kedro raw ([packages/datasets/GLOSSARY.md](../datasets/GLOSSARY.md))                                                                                                     |

## API

```ts
import type { Listing, Store } from '@deepagents/trajectory';
import {
  type Catalog,
  type ChangeSignal,
  type CopyConfiguration,
  type ExtractionCoverage,
  type PartitionStates,
  Source,
  type SourceMessage,
  type Stream,
} from '@eltjs/elt';

// Internal: one listing of the store for a read, so all streams cover the
// same sessions.
declare class StoreRead<Session> implements AsyncDisposable {
  readonly listings: readonly Listing<Session>[];
  constructor(listings: readonly Listing<Session>[]);
  [Symbol.asyncDispose](): Promise<void>;
}

export declare class CodingAgentSessionsSource<Session> extends Source<
  StoreRead<Session>
> {
  // `coding-agent-sessions:${store.adapter.agent}`
  readonly identity: string;
  protected readonly catalog: Catalog;
  readonly sessions: Stream;
  readonly steps: Stream;
  readonly toolCalls: Stream;
  readonly store: Store<Session>;
  constructor({ store }: { store: Store<Session> });
  protected open(
    _streams: readonly Stream[],
    _signal: AbortSignal | undefined,
    _states: unknown,
  ): Promise<StoreRead<Session>>;
  coverage(): ExtractionCoverage;
  // Always null: the agent writes its store while it runs.
  currentAsOf(): Promise<Date | null>;
  // One period of 60 s.
  changeSignals(streams: readonly Stream[]): Iterable<ChangeSignal>;
  protected extract(
    configuration: CopyConfiguration,
    _state: unknown,
    _partition: null,
    read: StoreRead<Session>,
    signal: AbortSignal | undefined,
    states: PartitionStates,
  ): AsyncGenerator<SourceMessage>;
}
```

The protected members are the `Source` contract of elt: the pipeline calls them, a host cannot.

## Documentation

**Recipes**

- [Copy only the sessions that changed](./docs/recipes/copy-only-the-sessions-that-changed.md)

**Decisions**

- [ADR 0001](./docs/adr/0001-a-copy-reads-a-session-again-only-when-its-fingerprint-changes.md): a copy reads a session again only when its fingerprint changes.
- [ADR 0002](./docs/adr/0002-a-step-or-tool-call-with-no-time-fails-the-stream.md): a step or a tool call that records no time fails the stream.

## Development

```sh
npx nx run coding-agent-sessions:typecheck
npx nx run coding-agent-sessions:test
```

- `src/coding-agent-sessions-source.ts`: the source, its listing, its fingerprint and its change signal.
- `src/streams/`: one file for each stream, with its JSON schema and the function that makes its rows.
- `src/instant.ts`, `src/gone.ts`: the UTC time of a step, and the test for a removed transcript.
- `src/coding-agent-sessions.test.ts`: copies of Claude Code transcripts into a SQLite file.

The source was first built in 765e15c, 3af0dc6 and fa05a6b (#9067).
