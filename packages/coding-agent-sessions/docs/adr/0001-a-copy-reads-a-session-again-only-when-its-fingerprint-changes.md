# A copy reads a session again only when its fingerprint changes

Status: Accepted 2026-12-20 (backlog #9067).

Decision-makers: the agent-backlog session “Eval dataset src folder structure” (e68ea63b) decided the grouped snapshot, the fingerprint and the poll from the evidence (765e15c, #9067); the agent-backlog session “Split logic in code” (83d92f70) took the subagent's file time into the change time (18b70d0, deepagents #9088); the agent-backlog session “Bronze layer status and workarounds” (94fc29ad) measured the listing (56d8fec, #9411). Ezz accepted the decision on 2026-12-20 ("Accept both", in the watched update-docs run of coding-agent-sessions).

`CodingAgentSessionsSource` copies the sessions of a `@deepagents/trajectory` store into three streams: `sessions`, `steps` and `tool_calls`. The store keeps one transcript file for each session, and one for each subagent of it. On devbox the Claude Code store holds about 20,000 sessions (19,941 on 2026-12-20, #9411). The facts:

- The trajectory `Store` gives no change signal of its own. A copy can only list the sessions and compare (`src/coding-agent-sessions-source.ts:53-56`).
- A listing gives each session its change time, `Listing.changed`, from the file times only. It reads no transcript content since `@deepagents/trajectory` 7.124.1 (56d8fec, #9411).
- A read of every session costs much more than a listing: the live extract after the move to 7.124.1 read every session again and took 8 min 19 s, against 341-389 ms for a listing of 19,941 sessions (#9411).
- The rows of a session come from the transcript and from the decoder of `@deepagents/trajectory`. A new release of the decoder can give other rows for a transcript that did not change (`src/coding-agent-sessions-source.ts:49-51`).

## Decision

Each stream is a grouped snapshot of elt with one group for each session, and a copy reads a session again only when its fingerprint changes. The fingerprint is `${readerVersion}:${decoderVersion}:${listing.changed.getTime()}` (`src/coding-agent-sessions-source.ts:146`):

1. `readerVersion` is the version of this package's readers. Raise it when a stream gives other rows for an unchanged transcript (`src/coding-agent-sessions-source.ts:45-47`).
2. `decoderVersion` is the version of the installed `@deepagents/trajectory` package (`src/coding-agent-sessions-source.ts:49-51`).
3. The change time is the newest file time of the session's transcripts, the main transcript and each subagent transcript. Since this package moved to `@deepagents/trajectory` 7.122.3, a change to a subagent transcript only also changes the session (18b70d0, deepagents #9088).

Each copy lists every session once, in `open`, so each stream covers the same sessions (`src/coding-agent-sessions-source.ts:58-68`, `:91-99`). Then `diffGroupedSnapshot` of `@eltjs/elt` keeps the saved rows of each session whose fingerprint is equal to the saved one, and does not read its transcript ([elt README, "Grouped snapshots"](https://github.com/ezzabuzaid/elt#grouped-snapshots)). It reads and compares each other session (`src/coding-agent-sessions-source.ts:125-157`).

The source gives one change signal: a period of 60 s (`pollIntervalMs = 60_000`, `src/coding-agent-sessions-source.ts:53-56`, `:113-123`).

## Considered Options

- **A full read of every session on each copy.** It needs no fingerprint, but one pass read for 8 min 19 s on devbox, and a poll comes each 60 s (#9411).
- **A fingerprint of the change time only.** A new `@deepagents/trajectory` release or a new reader can change the rows of an unchanged transcript. The copy would keep the old rows of those sessions (`src/coding-agent-sessions-source.ts:45-51`).
- **The change time of the main transcript only.** `ClaudeCodeStore` gave this before this package moved to 7.122.3. A session whose only change was in a subagent transcript kept its old rows until the main transcript was written again (deepagents #9088).
- **A change signal from the store.** The trajectory `Store` has none, so the source polls (`src/coding-agent-sessions-source.ts:53-55`).

## Consequences

- A new step in one transcript makes the copy read that session again, and no other session. Each stream writes only its new or changed rows.
- A new release of `@deepagents/trajectory` makes the next copy read every session again. The move to 7.124.1 did this in 8 min 19 s (#9411).
- A change to a reader that changes its rows needs a higher `readerVersion`. Nothing checks that a change raises it.
- Each poll lists every session, so the cost of a listing grows with the number of sessions. Before 7.124.1 the listing read up to 64 KB of each transcript: 19,930 sessions took 3,432 ms on the first pass and 1,419 ms on the second, against 105-116 ms for a walk with `stat` only (zukhruf session 9b6cfa40, 2026-12-19, deepagents #9077). Since 7.124.1 it reads no content: 19,941 sessions in 341-389 ms (#9411).

## Confirmation

- `src/coding-agent-sessions.test.ts`, test "a second pass over unchanged transcripts writes nothing, and an appended step loads alone with its session": a second copy over unchanged transcripts writes no row; after one appended step, the copy writes one `sessions` row and one `steps` row.
- `src/coding-agent-sessions.test.ts`, the fixture `sessionWithSubagent` dates its subagent transcript like its main one, because a session changes when any of its transcripts does (18b70d0, #9268).
- deepagents #9088: the probe on deepagents b13517c3 showed that a write to a subagent transcript only left `changed` as it was; deepagents d4f1865b sets `changed` to the newest file time of the main transcript and `subagents/*.jsonl`, with an integration test of `sessions({ since })`.
- #9411: on devbox on 2026-12-20, a listing of 19,941 sessions took 341-389 ms with `@deepagents/trajectory` 7.124.1. The live extract that followed the version change read every session again in 8 min 19 s, and gave 19,932 `raw_sessions` rows.
