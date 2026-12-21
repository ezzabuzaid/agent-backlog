import { View } from '@eltjs/elt-sqlite';

import type { Declaration } from './warehouse.ts';

export const silverLookups: Declaration = ({ ref, into }) =>
  new View({
    into,
    name: 'silver_lookups',
    description:
      'Each pick whose call before it in its trajectory is a search: the search and the item the agent picked after it. A list between them, or another pick, leaves the pick unpaired.',
    columns: {
      session_id: 'The session of the search and the pick.',
      trajectory_id:
        'The trajectory of the search and the pick: the session’s own id for its main transcript, agent-<id> for a subagent.',
      search_tool_call_id: 'The Bash tool call that ran the search.',
      pick_tool_call_id: 'The Bash tool call that ran the pick.',
      search_seq:
        'The place of the search among the agent-backlog calls of its command line, from silver_backlog_calls_parts.',
      pick_seq:
        'The place of the pick among the agent-backlog calls of its command line, from silver_backlog_calls_parts.',
      query: 'The query of the search.',
      flag: 'How the search matches: search (keywords) or similar (meaning).',
      item_id: 'The item the pick names.',
      at: 'When the agent wrote the step of the search, in UTC.',
      seen: 'sameLine when the pick ran in the command line of the search, so the agent chose it before it read the results; else shown when the output of the search printed the item; else unshown.',
      shown_rank:
        'The place of the item among the results the search printed, from 1; NULL when it printed no such result.',
      shown_count: 'How many results the search printed.',
    },
    sql: `
      WITH calls AS (
        SELECT
          session_id,
          trajectory_id,
          tool_call_id,
          seq,
          kind,
          item_id,
          LAG(kind) OVER trajectory AS before_kind,
          LAG(tool_call_id) OVER trajectory AS before_tool_call_id,
          LAG(seq) OVER trajectory AS before_seq,
          LAG(timestamp) OVER trajectory AS before_timestamp,
          LAG(query) OVER trajectory AS before_query,
          LAG(flag) OVER trajectory AS before_flag,
          LAG(shown_ids) OVER trajectory AS before_shown_ids
        FROM "${ref('silver_backlog_calls_parts').name}"
        WHERE kind IN ('search', 'list', 'pick')
        WINDOW trajectory AS (
          PARTITION BY session_id, trajectory_id
          ORDER BY step_id, timestamp, tool_call_id, seq
        )
      ),
      pairs AS (
        SELECT
          session_id,
          trajectory_id,
          before_tool_call_id AS search_tool_call_id,
          tool_call_id AS pick_tool_call_id,
          before_seq AS search_seq,
          seq AS pick_seq,
          before_query AS query,
          before_flag AS flag,
          item_id,
          before_timestamp AS at,
          (
            SELECT shown.key + 1
            FROM json_each(before_shown_ids) AS shown
            WHERE shown.value = item_id
          ) AS shown_rank,
          json_array_length(before_shown_ids) AS shown_count
        FROM calls
        WHERE kind = 'pick' AND before_kind = 'search'
      )
      SELECT
        session_id,
        trajectory_id,
        search_tool_call_id,
        pick_tool_call_id,
        search_seq,
        pick_seq,
        query,
        flag,
        item_id,
        at,
        CASE
          WHEN pick_tool_call_id = search_tool_call_id THEN 'sameLine'
          WHEN shown_rank IS NOT NULL THEN 'shown'
          ELSE 'unshown'
        END AS seen,
        shown_rank,
        shown_count
      FROM pairs
    `,
  });
