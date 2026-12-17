import type {
  Adapter,
  Listing,
  ToolCallFact,
  Trajectory,
} from '@deepagents/trajectory';
import { Stream, validateRecords } from '@eltjs/elt';

import { instant } from '../instant.ts';

// elt requires every property on every record and declares no conditional
// schema (oneOf, if/then), so the fields of a returned call are nullable and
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
    description:
      'When the agent wrote the step that made the call, in UTC. The agent deletes a whole transcript once its last change is older than its retention, so a call is never kept longer than its own time; a row whose session the agent removed after that stays.',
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
    enum: ['returned', 'unreturned'],
    description:
      'Whether the transcript holds the call’s result: returned, or unreturned when the session stopped or ended before the result came back. result and is_error are null exactly on an unreturned row.',
  },
  result: {
    type: ['string', 'null'],
    description:
      'The result’s text as the transcript kept it; for an output Claude Code saved to tool-results/, its <persisted-output> preview. Null exactly when status is unreturned.',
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
  emitsDeletes: true,
  expiresBy: 'timestamp',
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

function result(call: ToolCallFact) {
  return call.kind === 'returned'
    ? { status: call.kind, result: call.result, is_error: call.isError }
    : { status: call.kind, result: null, is_error: null };
}

export function toolCallRecords(
  adapter: Adapter<unknown>,
  listing: Listing<unknown>,
  trajectory: Trajectory,
) {
  return validateRecords(
    toolCallsStream,
    adapter.facts.toolCalls(trajectory).map((call) => ({
      session_id: listing.id,
      trajectory_id: call.trajectoryId,
      tool_call_id: call.toolCallId,
      step_id: call.stepId,
      timestamp: callTime(listing, call),
      tool: call.tool,
      arguments: JSON.stringify(call.arguments),
      ...result(call),
    })),
    adapter.agent,
  );
}
