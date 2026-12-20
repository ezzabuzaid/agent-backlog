import type {
  Listing,
  SessionInfo,
  Store,
  Trajectory,
} from '@deepagents/trajectory';
import { Stream, validateRecords } from '@eltjs/elt';

import { isGone } from '../gone.ts';
import { instant, stepTime } from '../instant.ts';

const properties = {
  session_id: {
    type: 'string',
    minLength: 1,
    description:
      'The session’s id in its store: the Claude Code session id, the Codex root thread id.',
  },
  agent: {
    type: 'string',
    minLength: 1,
    description:
      'The agent that wrote the session, as trajectory names it: claude-code, codex, …',
  },
  cwd: {
    type: ['string', 'null'],
    description:
      'The folder the session ran in, as its first entries record it; null when they record none.',
  },
  headless: {
    type: ['boolean', 'null'],
    description:
      'Whether no person was at the keyboard: Claude Code’s sdk-cli entrypoint (claude -p, the Agent SDK), Codex’s exec source; null when the session records no entrypoint or source.',
  },
  started_at: {
    type: 'string',
    format: 'date-time',
    precision: 3,
    description: 'The time of the session’s first step, in UTC.',
  },
  changed_at: {
    type: 'string',
    format: 'date-time',
    precision: 3,
    description:
      'The last change of the session’s transcript, in UTC: its file time when the store listed it.',
  },
} as const;

export const sessionsStream = new Stream({
  name: 'sessions',
  jsonSchema: {
    type: 'object',
    description:
      'One row per session of the store: one transcript of a coding agent, with the subagents it started.',
    properties,
    required: Object.keys(properties),
  },
  primaryKey: ['session_id'],
  supportedSyncModes: ['full_refresh', 'incremental'],
  sourceDefinedCursor: true,
});

// A session the agent removed since its trajectory was read has no row.
export async function sessionRecords(
  store: Store<unknown>,
  listing: Listing<unknown>,
  trajectory: Trajectory,
) {
  let info: SessionInfo;
  try {
    info = await store.sessionInfo(listing);
  } catch (error) {
    if (isGone(error)) return [];
    throw error;
  }
  return validateRecords(
    sessionsStream,
    [
      {
        session_id: listing.id,
        agent: store.adapter.agent,
        cwd: info.cwd ?? null,
        headless: info.headless ?? null,
        started_at: stepTime(listing, trajectory.steps[0]),
        changed_at: instant(listing.changed),
      },
    ],
    store.adapter.agent,
  );
}
