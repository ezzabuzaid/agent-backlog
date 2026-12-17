import type { Listing, Step, Trajectory } from '@deepagents/trajectory';
import { Stream, validateRecords } from '@eltjs/elt';

import { stepTime } from '../instant.ts';

const properties = {
  session_id: {
    type: 'string',
    minLength: 1,
    description:
      'The session that holds the step, the id of the sessions stream.',
  },
  trajectory_id: {
    type: 'string',
    minLength: 1,
    description:
      'The trajectory that holds the step: the session’s own id for its main transcript, agent-<id> for a Claude Code subagent.',
  },
  step_id: {
    type: 'integer',
    minimum: 1,
    description: 'The step’s place in its trajectory, from 1 (ATIF step_id).',
  },
  source: {
    type: 'string',
    enum: ['user', 'agent', 'system'],
    description:
      'Who made the step: user (a person or a queued prompt), agent (a model reply) or system (bookkeeping the agent shows the model).',
  },
  timestamp: {
    type: 'string',
    format: 'date-time',
    precision: 3,
    description:
      'When the agent wrote the step, in UTC. The agent deletes a whole transcript once its last change is older than its retention, so a step is never kept longer than its own time; a row whose session the agent removed after that stays.',
  },
  message: {
    type: 'string',
    description:
      'The step’s text: its text parts joined by a blank line; an image or audio part leaves no text.',
  },
  model: {
    type: ['string', 'null'],
    description:
      'The model that wrote an agent step; null for other steps and when the agent records none.',
  },
} as const;

export const stepsStream = new Stream({
  name: 'steps',
  jsonSchema: {
    type: 'object',
    description:
      'One row per step of each session: the main transcript’s steps and those of every subagent it started.',
    properties,
    required: Object.keys(properties),
  },
  primaryKey: ['session_id', 'trajectory_id', 'step_id'],
  supportedSyncModes: ['full_refresh', 'incremental'],
  sourceDefinedCursor: true,
  emitsDeletes: true,
  expiresBy: 'timestamp',
});

// Copied from @deepagents/trajectory's walkSteps (src/steps.ts), which its
// index does not export (#7526 exports it); delete this copy then.
function* walkSteps(
  trajectory: Trajectory,
): Generator<{ trajectoryId: string; step: Step }> {
  const trajectoryId = trajectory.trajectory_id ?? trajectory.session_id;
  if (trajectoryId == null)
    throw new TypeError(
      'the trajectory has neither a trajectory_id nor a session_id',
    );
  for (const step of trajectory.steps) yield { trajectoryId, step };
  for (const subagent of trajectory.subagent_trajectories ?? [])
    yield* walkSteps(subagent);
}

function text(message: Step['message']): string {
  if (typeof message === 'string') return message;
  return message
    .flatMap((part) => (part.type === 'text' ? [part.text] : []))
    .join('\n\n');
}

export function stepRecords(
  agent: string,
  listing: Listing<unknown>,
  trajectory: Trajectory,
) {
  return validateRecords(
    stepsStream,
    walkSteps(trajectory)
      .map(({ trajectoryId, step }) => ({
        session_id: listing.id,
        trajectory_id: trajectoryId,
        step_id: step.step_id,
        source: step.source,
        timestamp: stepTime(listing, step),
        message: text(step.message),
        model: step.source === 'agent' ? (step.model_name ?? null) : null,
      }))
      .toArray(),
    agent,
  );
}
