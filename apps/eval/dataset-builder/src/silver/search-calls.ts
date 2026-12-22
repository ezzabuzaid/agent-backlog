import { View } from '@eltjs/elt-sqlite';

import { sessions } from '../bronze/coding-agent-sessions.ts';
import { destination } from '../destination.ts';
import { backlogCallsParts } from './backlog-calls.ts';

export default new View({
  into: destination,
  name: 'silver_search_calls',
  description:
    'Each search an agent ran: one query under one flag in one tool call, whether the agent opened an item after it or not. A search that its command line repeats is one row, and so is a search whose tool call several sessions hold, since a forked session copies the tool calls of the first.',
  columns: {
    tool_call_id: 'The Bash tool call that ran the search.',
    flag: 'How the search matches: search (keywords) or similar (meaning).',
    query: 'The query of the search.',
    session_id:
      'The session of the search: of the sessions that hold its tool call, the one that started first, then the one with the smallest id.',
    trajectory_id:
      'The trajectory of the search in that session: the session’s own id for its main transcript, agent-<id> for a subagent.',
    step_id: 'The agent step of that trajectory that made the tool call.',
    at: 'When the agent wrote that step, in UTC.',
  },
  // LEFT JOIN, since a session removed while bronze read it has tool calls
  // and no row in sessions.
  sql: `
      WITH ranked AS (
        SELECT
          call.tool_call_id,
          call.flag,
          call.query,
          call.session_id,
          call.trajectory_id,
          call.step_id,
          call.timestamp AS at,
          ROW_NUMBER() OVER (
            PARTITION BY call.tool_call_id, call.flag, call.query
            ORDER BY
              session.started_at NULLS LAST,
              call.session_id,
              call.trajectory_id,
              call.step_id,
              call.seq
          ) AS place
        FROM "${backlogCallsParts.name}" AS call
        LEFT JOIN "${sessions.name}" AS session
          ON session.session_id = call.session_id
        WHERE call.kind = 'search'
      )
      SELECT
        tool_call_id,
        flag,
        query,
        session_id,
        trajectory_id,
        step_id,
        at
      FROM ranked
      WHERE place = 1
    `,
});
