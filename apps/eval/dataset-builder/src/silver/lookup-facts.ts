import { View } from '@eltjs/elt-sqlite';

import { itemEvents } from '../bronze/agent-backlog.ts';
import { destination } from '../destination.ts';
import { backlogCallsParts } from './backlog-calls.ts';
import backlogItems from './backlog-items.ts';
import createdItems from './created-items.ts';
import lookups from './lookups.ts';

export default new View({
  into: destination,
  name: 'silver_lookup_facts',
  description:
    'Each lookup of silver_lookups with what tells a re-finding apart: whether its session had named, filed or written the answer before the search, and how old the answer was at the search.',
  columns: {
    session_id: 'The session of the lookup.',
    trajectory_id: 'The trajectory of the lookup.',
    pick_tool_call_id: 'The Bash tool call that ran the pick of the lookup.',
    pick_seq:
      'The place of the pick among the agent-backlog calls of its command line.',
    session_touched_answer_before:
      '1 when the same session, in any of its trajectories, touched the answer item before the search, else 0. A touch is an agent-backlog call that named the item, a command line of silver_created_items that filed it, other than the search’s own, or a write of it in bronze item_events. A call is before the search when it is earlier in the search’s own trajectory, or when its step, in another trajectory, is older than the search’s; a write is before it when its time is older than the search’s step. The event log starts on 2026-11-26, so an older write that no call shows is missed.',
    answer_age_ms:
      'The time of the search minus the time the answer item was filed, in milliseconds; negative when the item was filed after the search; NULL when bronze holds no such item.',
  },
  sql: `
      WITH lookups AS (
        SELECT
          lookup.session_id,
          lookup.trajectory_id,
          lookup.pick_tool_call_id,
          lookup.pick_seq,
          lookup.item_id,
          lookup.at,
          CAST(round(unixepoch(lookup.at, 'subsec') * 1000) AS INTEGER) AS at_ms,
          lookup.search_tool_call_id,
          lookup.search_seq,
          search.step_id AS search_step_id
        FROM "${lookups.name}" AS lookup
        JOIN "${backlogCallsParts.name}" AS search
          ON search.session_id = lookup.session_id
          AND search.trajectory_id = lookup.trajectory_id
          AND search.tool_call_id = lookup.search_tool_call_id
          AND search.seq = lookup.search_seq
      ),
      touches AS MATERIALIZED (
        SELECT session_id, trajectory_id, step_id, timestamp, tool_call_id, seq, item_id
        FROM "${backlogCallsParts.name}"
        WHERE item_id IS NOT NULL
      ),
      created AS MATERIALIZED (
        SELECT session_id, trajectory_id, step_id, timestamp, tool_call_id, item_id
        FROM "${createdItems.name}"
      ),
      writes AS MATERIALIZED (
        SELECT session AS session_id, item_id, at_ms
        FROM "${itemEvents.name}"
      ),
      items AS (
        SELECT item_id, created_at_ms
        FROM "${backlogItems.name}"
      )
      SELECT
        lookup.session_id,
        lookup.trajectory_id,
        lookup.pick_tool_call_id,
        lookup.pick_seq,
        EXISTS (
          SELECT 1 FROM touches AS touch
          WHERE touch.session_id = lookup.session_id
            AND touch.item_id = lookup.item_id
            AND CASE
              WHEN touch.trajectory_id = lookup.trajectory_id
                THEN (touch.step_id, touch.timestamp, touch.tool_call_id, touch.seq)
                  < (lookup.search_step_id, lookup.at, lookup.search_tool_call_id, lookup.search_seq)
              ELSE touch.timestamp < lookup.at
            END
        ) OR EXISTS (
          SELECT 1 FROM created
          WHERE created.session_id = lookup.session_id
            AND created.item_id = lookup.item_id
            AND CASE
              WHEN created.trajectory_id = lookup.trajectory_id
                THEN (created.step_id, created.timestamp, created.tool_call_id)
                  < (lookup.search_step_id, lookup.at, lookup.search_tool_call_id)
              ELSE created.timestamp < lookup.at
            END
        ) OR EXISTS (
          SELECT 1 FROM writes AS write
          WHERE write.session_id = lookup.session_id
            AND write.item_id = lookup.item_id
            AND write.at_ms < lookup.at_ms
        ) AS session_touched_answer_before,
        lookup.at_ms - item.created_at_ms AS answer_age_ms
      FROM lookups AS lookup
      LEFT JOIN items AS item ON item.item_id = lookup.item_id
    `,
});
