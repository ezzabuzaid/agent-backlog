# Coding agent sessions

An elt source that copies the sessions of a coding agent into a warehouse, as the bronze source of the agent-backlog search dataset. It reads a `Store` of `@deepagents/trajectory` and gives the streams `sessions`, `steps` and `tool_calls` (765e15c, 3af0dc6, #9067). The words step, trajectory and subagent are those of `@deepagents/trajectory`, which takes them from ATIF, Harbor's [Agent Trajectory Interchange Format](https://github.com/harbor-framework/harbor/tree/main/src/harbor/models/trajectories). Bronze, silver and gold have the meanings of [the datasets glossary](https://github.com/ezzabuzaid/capricious/blob/main/packages/datasets/GLOSSARY.md). Source, stream, copy, connection, destination and change signal have the meanings of [the elt glossary](https://github.com/ezzabuzaid/elt/blob/main/packages/elt/CONTEXT.md).

## Language

**Session**:
One run of a coding agent, as its store lists it under one id: the Claude Code session id, or the root id that Codex writes (`Listing.id`). A session holds one main transcript and the transcripts of the subagents it started. It is one row of the `sessions` stream, and one group of the copy: the copy reads a session again only when its fingerprint changes.
_Avoid_: Conversation, chat, thread (Codex's word for one of its parts), trajectory (the decoded form of one transcript)

**Transcript**:
The file in which the agent records one session or one subagent, as it runs. The agent writes it; the package only reads it. A transcript that leaves the store keeps its rows (test "a transcript removed from the store keeps its sessions, steps and tool calls rows").
_Avoid_: Log, history, session (the transcripts of one id together), trajectory (the decoded form)

**Trajectory**:
The decoded form of one transcript: a `Trajectory` object of `@deepagents/trajectory`, which holds the steps and, in `subagent_trajectories`, the trajectories of the subagents. In the rows, `trajectory_id` is the session's own id for its main transcript, and `agent-<id>` for a Claude Code subagent (`src/streams/steps-stream.ts`).
_Avoid_: Transcript (the file), session (a session can hold more than one trajectory)

**Step**:
One item of a trajectory's `steps`, as ATIF defines it. Its `step_id` counts from 1 in each trajectory. Its `source` is `user` (a person or a queued prompt), `agent` (a model reply) or `system` (bookkeeping that the agent shows the model). It is one row of the `steps` stream.
_Avoid_: Message (the step's text, the `message` field), turn, entry, event

**Tool call**:
One call that an `agent` step made to a tool, with its result when the transcript holds one. `@deepagents/trajectory`'s `adapter.facts.toolCalls` gives it, and its id is the one the agent wrote: Claude Code's `tool_use` id, or Codex's `call_id`. It is one row of the `tool_calls` stream.
_Avoid_: Tool use (Claude Code's name for the block), function call, action

**Persisted output**:
The full text of a tool output that Claude Code saved to the session's `tool-results/` folder instead of its transcript, which keeps only a `<persisted-output>` preview. `Store.persistedOutputs` of `@deepagents/trajectory` reads it, once for each changed session. The `persisted_output` field of the `tool_calls` stream holds it, and `result` keeps the preview, what the agent saw. It is null when the output stayed in the transcript, when the saved file is gone, and on an unreturned row (test "a copy loads the full text of an output saved to tool-results/ beside its preview, and null when the saved file is gone or the call is unreturned").
_Avoid_: Tool result file, overflow, full result (`result` is the preview)

**Subagent**:
An agent that the agent of a session started, with its own transcript and trajectory. Its steps and tool calls carry the `session_id` of the session that started it, and its own `trajectory_id`. A change of its transcript changes its session too.
_Avoid_: Child session, sub-session (a subagent is part of one session, not a session)

**Listing**:
What the store lists for one session, with its change time: `Listing` of `@deepagents/trajectory`, with `session`, `id` and `changed`. `Store.sessions` gives it and reads no transcript content (#9411). Each copy lists every session of the store once, so every stream covers the same sessions.
_Avoid_: Index entry, scan, session (the run that the listing points to)

**Change time**:
The newest file time of the transcripts of a session, as the store listed it: `Listing.changed`. The `changed_at` field of the `sessions` stream holds it, in UTC.
_Avoid_: Modified time, updated at, last activity (it is a file time, not the time of a step)

**Fingerprint**:
The value that tells the copy whether to read a session again: the number of the package's reader, the release of `@deepagents/trajectory` and the change time, joined as `<reader number>:<trajectory release>:<change time in ms>` (`src/coding-agent-sessions-source.ts`). A session with the same fingerprint as in the last copy keeps its rows unread. The reader's number goes up when the rows of an unchanged transcript change.
_Avoid_: Hash, checksum (nothing is hashed), version (one of its three parts)

**Headless**:
No person was at the keyboard during the session: Claude Code's `sdk-cli` entrypoint (`claude -p`, the Agent SDK), or Codex's `exec` source. The `headless` field takes it from `Store.sessionInfo`, once for each changed session, and is null when the session records no entrypoint or source (56d8fec, #9411; test "a session that records no entrypoint loads with no headless, and its cwd comes from the first entry that names one").
_Avoid_: Non-interactive, automated, batch, unattended

**Returned, denied, unreturned**:
The `status` of a tool call. Returned: the call ran, and the transcript holds its result. Denied: Claude Code records that it refused, interrupted or skipped the call, and `result` holds the text that the agent read instead. Unreturned: the session stopped or ended before the result came back, so `result` and `is_error` are null on that row, and only there. elt has no conditional schema, so the status tells which rows hold a result (`src/streams/tool-calls-stream.ts`).
_Avoid_: Failed (`is_error` marks a returned call that failed), blocked, rejected, pending, missing, orphaned
