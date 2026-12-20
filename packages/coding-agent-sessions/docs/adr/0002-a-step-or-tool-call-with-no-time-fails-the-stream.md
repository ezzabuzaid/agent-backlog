# A step or a tool call that records no time fails the stream

Status: Accepted 2026-12-20 (backlog #9067).

Decision-makers: the agent-backlog session "Eval dataset src folder structure" (`e68ea63b-b6d6-4548-b1b3-426529327f27`, the session that made 765e15c), which decided from the probe of 39,712 steps below. The owner chose on no split for this decision. Ezz accepted the decision on 2026-12-20 ("Accept both", in the watched update-docs run of coding-agent-sessions).

Each row of the three streams holds a time: `started_at` of `sessions` is the time of the session's first step, `timestamp` of `steps` is the time of the step, and `timestamp` of `tool_calls` is the time of the step that made the call. The JSON schema of each stream declares these fields as `type: 'string'` with `format: 'date-time'`, and not as null (`src/streams/sessions-stream.ts`, `src/streams/steps-stream.ts`, `src/streams/tool-calls-stream.ts`).

`@deepagents/trajectory` does not promise a time. A `Step` has `timestamp?: string | null` (ATIF, `dist/atif.d.ts`), and a `ToolCallFact` has `timestamp?: string` (`dist/facts.d.ts`). So the source must do something when a step or a tool call has no time.

Before the first commit, the implementer of #9067 read 60 sessions of the Claude Code store, with their subagents: 39,712 steps (see `## Confirmation`). Each step had a time, and each time was an ISO 8601 time in UTC. No step had no time.

## Decision

A step or a tool call that records no time fails the stream with a `TypeError`: "Step N of session X records no time". The source writes no filler time.

- `stepTime` in `src/instant.ts` throws for a step whose `timestamp` is `null` or absent. The `sessions` stream uses it for `started_at`, and the `steps` stream for `timestamp` (765e15c).
- `callTime` in `src/streams/tool-calls-stream.ts` throws for a tool call whose `timestamp` is absent, with the same message (3af0dc6).

All Claude Code steps in the probe had a time. Thus a step without one is a transcript that this source cannot place, not a row that needs a filler time.

## Considered Options

- **Write a filler time, such as the epoch, the time of the previous step or the time of the file.** A reader cannot tell a filler time from a real time. Bronze copies the source as it is (README, "What the package does not do"), and a filler time is a value that the transcript does not hold.
- **Make the time field nullable.** Each reader of `started_at` and `timestamp` must then handle null, for a case that the probe did not find in 39,712 steps.
- **Skip the step or the tool call.** The copy then loses a row and does not tell. The `steps` rows of the trajectory then have a gap in `step_id`.

## Consequences

- One transcript with a step that has no time stops its stream. The error names the step and the session, so the transcript can be found (README, "Errors").
- The time fields stay non-null strings, UTC to the millisecond, in every row.
- The probe read only Claude Code sessions, and only 60 of them. A future agent or a future Claude Code version can write a step with no time. Then this decision must change in a new ADR.
- The check in `callTime` tests only for `undefined`, because `ToolCallFact.timestamp` is `string` or absent. `stepTime` tests for `null` and `undefined`, because `Step.timestamp` can be both.

## Confirmation

- The probe: on 2026-12-17, the implementer subagent of #9067 read the first 60 sessions that `ClaudeCodeStore` of `@deepagents/trajectory` listed as changed in the 3 days before, with the subagents of each session. The result was `sessions: 60, steps: 39712, missing: 0, bad: 0`. `bad` counts a time that `Date.parse` cannot read or that does not end in `Z`. The program and its printed result are in the subagent's transcript, `~/.claude/projects/-Users-ezzabuzaid-Desktop-January-agent-backlog/e68ea63b-b6d6-4548-b1b3-426529327f27/subagents/agent-aafb896a49d2ece48.jsonl`: the Bash call `toolu_0178iM5ESPx5ZfgUoGoNLbX1` on line 184, and its result on line 185 (record `7164d031-f30a-4387-9afe-55f640601664`, 2026-12-17T16:03:41Z, before 765e15c at 16:31Z). The comment above `stepTime` in `src/instant.ts` records the probe (765e15c).
- The code: `stepTime` in `src/instant.ts` (765e15c) and `callTime` in `src/streams/tool-calls-stream.ts` (3af0dc6).
- No test in `src/coding-agent-sessions.test.ts` gives a step or a tool call with no time. Each fixture step has a time.
