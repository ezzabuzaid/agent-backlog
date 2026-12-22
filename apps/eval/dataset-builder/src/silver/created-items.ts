import { View } from '@eltjs/elt-sqlite';

import { destination } from '../destination.ts';
import { backlogCallsParts } from './backlog-calls.ts';
import backlogItems from './backlog-items.ts';

export default new View({
  into: destination,
  name: 'silver_created_items',
  description:
    'Each item that a command line with a create call filed: its output printed the item, and the item was filed at or after the step of the line.',
  columns: {
    session_id: 'The session of the create.',
    trajectory_id:
      'The trajectory of the create: the session’s own id for its main transcript, agent-<id> for a subagent.',
    tool_call_id: 'The Bash tool call that ran the command line.',
    step_id: 'The agent step that made the tool call.',
    timestamp: 'When the agent wrote that step, in UTC.',
    item_id: 'The item the command line filed.',
  },
  // DISTINCT, since each create of one line holds every id the line printed.
  sql: `
      SELECT DISTINCT
        line.session_id,
        line.trajectory_id,
        line.tool_call_id,
        line.step_id,
        line.timestamp,
        item.item_id
      FROM "${backlogCallsParts.name}" AS line
      JOIN json_each(line.shown_ids) AS printed
      JOIN "${backlogItems.name}" AS item
        ON item.item_id = printed.value
      WHERE line.kind = 'create'
        AND item.created_at_ms
          >= CAST(round(unixepoch(line.timestamp, 'subsec') * 1000) AS INTEGER)
    `,
});
