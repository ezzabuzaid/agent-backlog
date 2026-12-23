import { View } from '@eltjs/elt-sqlite';

import { sessions } from '../bronze/coding-agent-sessions.ts';
import { destination } from '../destination.ts';
import { backlogSearchesParts } from './backlog-searches.ts';

export default new View({
  into: destination,
  name: 'silver_searches',
  description:
    'Each search an agent ran: one query under one flag in one tool call, whether the agent opened an item after it or not. A search that its command line repeats is one row, and so is a search whose tool call several sessions hold, since a forked session copies the tool calls of the first.',
  columns: {
    search_id:
      'The id of the search, as silver_backlog_searches_parts makes it.',
    session_id:
      'The session of the search: of the sessions that hold its tool call, the one that started first, then the one with the smallest id.',
    trajectory_id:
      'The trajectory of the search in that session: the session’s own id for its main transcript, agent-<id> for a subagent.',
    tool_call_id: 'The Bash tool call that ran the search.',
    at: 'When the agent wrote the step of the search, in UTC.',
    flag: 'How the search matches: search (keywords) or similar (meaning).',
    query: 'The query of the search, as the agent wrote it.',
  },
  // LEFT JOIN, since a session removed while bronze read it has tool calls
  // and no row in sessions.
  sql: `
      WITH ranked AS (
        SELECT
          search.search_id,
          search.session_id,
          search.trajectory_id,
          search.tool_call_id,
          search.timestamp AS at,
          search.flag,
          search.query,
          ROW_NUMBER() OVER (
            PARTITION BY search.search_id
            ORDER BY
              session.started_at NULLS LAST,
              search.session_id,
              search.trajectory_id,
              search.step_id,
              search.seq
          ) AS place
        FROM "${backlogSearchesParts.name}" AS search
        LEFT JOIN "${sessions.name}" AS session
          ON session.session_id = search.session_id
      )
      SELECT
        search_id,
        session_id,
        trajectory_id,
        tool_call_id,
        at,
        flag,
        query
      FROM ranked
      WHERE place = 1
    `,
});
