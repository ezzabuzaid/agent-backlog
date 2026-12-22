import type {
  Listing,
  Store,
  ToolCallFact,
  Trajectory,
} from '@deepagents/trajectory';
import { Stream, validateRecords } from '@eltjs/elt';

import { instant } from '../instant.ts';

// elt requires every property on every record and declares no conditional
// schema (oneOf, if/then), so the fields of a call's result are nullable and
// `status` says which rows hold them: null exactly on an unreturned row.
const properties = {
  session_id: {
    type: 'string',
    minLength: 1,
    description:
      'The session that holds the call, the id of the sessions stream.',
  },
  trajectory_id: {
    type: 'string',
    minLength: 1,
    description:
      'The trajectory that holds the call: the session’s own id for its main transcript, agent-<id> for a Claude Code subagent.',
  },
  tool_call_id: {
    type: 'string',
    minLength: 1,
    description:
      'The call’s id as the agent wrote it: Claude Code’s tool_use id, Codex’s call_id.',
  },
  step_id: {
    type: 'integer',
    minimum: 1,
    description:
      'The agent step that made the call, the step_id of the steps stream in the same trajectory.',
  },
  timestamp: {
    type: 'string',
    format: 'date-time',
    precision: 3,
    description: 'When the agent wrote the step that made the call, in UTC.',
  },
  tool: {
    type: 'string',
    minLength: 1,
    description: 'The tool the agent called, by the name the agent gave it.',
  },
  arguments: {
    type: 'string',
    minLength: 2,
    description: 'The call’s arguments, as a JSON object.',
  },
  status: {
    type: 'string',
    enum: ['returned', 'denied', 'unreturned'],
    description:
      'What became of the call: returned when it ran and its result came back; denied when Claude Code records that it refused the call, for a hook, a permission rule or mode, auto mode or the user, or that it interrupted or skipped the call; unreturned when the session stopped or ended before a result came back. Codex and older Claude Code versions record no refusal, so a call they refused is returned. result and is_error are null exactly on an unreturned row.',
  },
  result: {
    type: ['string', 'null'],
    description:
      'The result’s text as the transcript kept it; for an output Claude Code saved to tool-results/, its <persisted-output> preview; for a denied call, the text the agent read in place of an output. Null exactly when status is unreturned.',
  },
  persisted_output: {
    type: ['string', 'null'],
    description:
      'The full text of an output Claude Code saved outside the transcript, in tool-results/, whose preview result holds. Null when the output stayed in the transcript, when its saved file is gone, or when status is unreturned.',
  },
  is_error: {
    type: ['boolean', 'null'],
    description:
      'Whether the transcript marks the result failed: Claude Code’s is_error, Codex’s failed event or non-zero exit code. Null exactly when status is unreturned.',
  },
} as const;

export const toolCallsStream = new Stream({
  name: 'tool_calls',
  jsonSchema: {
    type: 'object',
    description:
      'One row per tool call of each session, in its main transcript and in every subagent it started, joined to its result when the transcript holds one.',
    properties,
    required: Object.keys(properties),
  },
  primaryKey: ['session_id', 'trajectory_id', 'tool_call_id'],
  supportedSyncModes: ['full_refresh', 'incremental'],
  sourceDefinedCursor: true,
});

// A call without a time is a transcript this source cannot place, as a step
// without one is (instant.ts).
function callTime(listing: Listing<unknown>, call: ToolCallFact): string {
  if (call.timestamp === undefined)
    throw new TypeError(
      `Step ${call.stepId} of session ${listing.id} records no time`,
    );
  return instant(new Date(call.timestamp));
}

const callKey = (trajectoryId: string, toolCallId: string) =>
  JSON.stringify([trajectoryId, toolCallId]);

function result(
  call: ToolCallFact,
  saved: ReadonlyMap<string, string>,
  denied: ReadonlySet<string>,
) {
  const key = callKey(call.trajectoryId, call.toolCallId);
  return call.kind === 'returned'
    ? {
        status: denied.has(key) ? 'denied' : call.kind,
        result: call.result,
        is_error: call.isError,
        persisted_output: saved.get(key) ?? null,
      }
    : {
        status: call.kind,
        result: null,
        is_error: null,
        persisted_output: null,
      };
}

export async function toolCallRecords(
  store: Store<unknown>,
  listing: Listing<unknown>,
  trajectory: Trajectory,
) {
  // elt has no source message for a problem that does not fail the stream, so
  // a saved file that is gone leaves persisted_output null and its diagnostic
  // goes nowhere.
  const { outputs } = await store.persistedOutputs(listing, trajectory);
  const saved = new Map(
    outputs.map((output) => [
      callKey(output.trajectoryId, output.toolCallId),
      output.text,
    ]),
  );
  const { facts } = store.adapter;
  const denied = new Set(
    facts
      .toolDenials(trajectory)
      .map((denial) => callKey(denial.trajectoryId, denial.toolCallId)),
  );
  return validateRecords(
    toolCallsStream,
    facts.toolCalls(trajectory).map((call) => ({
      session_id: listing.id,
      trajectory_id: call.trajectoryId,
      tool_call_id: call.toolCallId,
      step_id: call.stepId,
      timestamp: callTime(listing, call),
      tool: call.tool,
      arguments: JSON.stringify(call.arguments),
      ...result(call, saved, denied),
    })),
    store.adapter.agent,
  );
}
