import { View } from '@eltjs/elt-sqlite';

import { destination } from '../destination.ts';
import { backlogCallsParts } from './backlog-calls.ts';
import backlogItems from './backlog-items.ts';
import createdItems from './created-items.ts';

export default new View({
  into: destination,
  name: 'silver_lookups',
  description:
    'Each pick whose call before it in its trajectory is a search: the search and the item the agent picked after it. A list between them, or another pick, leaves the pick unpaired. A lookup is kept only when the agent chose, from the results it read, an item that existed at the search.',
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
    shown_rank:
      'The place of the item among the results the search printed, from 1; an item the command line of the search filed is no result; NULL when it printed no such result.',
    shown_count:
      'How many results the search printed, without the items its command line filed.',
    kept: '1 when the lookup can be used, else 0.',
    reason:
      'NULL when kept, else the first that holds: same_step when the pick ran in the agent step of the search, so the agent chose it before it read the results; not_shown when the item is not among the results the search printed; answer_missing when no item with the picked id existed at the search: silver_backlog_items has none, or the one it has was filed after the search, since the backlog once gave the id of a removed item to a newer one.',
  },
  sql: `
      WITH created AS MATERIALIZED (
        SELECT session_id, trajectory_id, tool_call_id, item_id
        FROM "${createdItems.name}"
      ),
      items AS (
        SELECT item_id, created_at_ms
        FROM "${backlogItems.name}"
      ),
      calls AS (
        SELECT
          session_id,
          trajectory_id,
          tool_call_id,
          step_id,
          seq,
          kind,
          item_id,
          LAG(kind) OVER trajectory AS before_kind,
          LAG(tool_call_id) OVER trajectory AS before_tool_call_id,
          LAG(step_id) OVER trajectory AS before_step_id,
          LAG(seq) OVER trajectory AS before_seq,
          LAG(timestamp) OVER trajectory AS before_timestamp,
          LAG(query) OVER trajectory AS before_query,
          LAG(flag) OVER trajectory AS before_flag,
          LAG(shown_ids) OVER trajectory AS before_shown_ids
        FROM "${backlogCallsParts.name}"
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
          step_id = before_step_id AS is_same_step,
          (
            SELECT json_group_array(printed.value ORDER BY printed.key)
            FROM json_each(before_shown_ids) AS printed
            WHERE printed.value NOT IN (
              SELECT created.item_id
              FROM created
              WHERE created.session_id = calls.session_id
                AND created.trajectory_id = calls.trajectory_id
                AND created.tool_call_id = calls.before_tool_call_id
            )
          ) AS result_ids
        FROM calls
        WHERE kind = 'pick' AND before_kind = 'search'
      ),
      ranked AS (
        SELECT
          *,
          (
            SELECT result.key + 1
            FROM json_each(result_ids) AS result
            WHERE result.value = item_id
          ) AS shown_rank
        FROM pairs
      ),
      reasoned AS (
        SELECT
          ranked.*,
          CASE
            WHEN ranked.is_same_step THEN 'same_step'
            WHEN ranked.shown_rank IS NULL THEN 'not_shown'
            WHEN answer.item_id IS NULL
              OR answer.created_at_ms
                > CAST(round(unixepoch(ranked.at, 'subsec') * 1000) AS INTEGER)
              THEN 'answer_missing'
          END AS reason
        FROM ranked
        LEFT JOIN items AS answer ON answer.item_id = ranked.item_id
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
        shown_rank,
        json_array_length(result_ids) AS shown_count,
        reason IS NULL AS kept,
        reason
      FROM reasoned
    `,
});
