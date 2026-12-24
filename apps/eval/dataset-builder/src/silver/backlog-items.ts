import { View } from '@eltjs/elt-sqlite';

import { backlogItems } from '../bronze/agent-backlog.ts';
import { destination } from '../destination.ts';

export default new View({
  into: destination,
  name: 'silver_backlog_items',
  description:
    'Each backlog item of bronze with the facts of it that silver views join.',
  columns: {
    item_id: 'The backlog item, as bronze backlog_items names it.',
    title: 'The title of the item.',
    description: 'The description of the item, as bronze holds it.',
    filed_at: 'When the item was filed, in UTC.',
  },
  sql: `
      SELECT
        id AS item_id,
        title,
        description,
        strftime('%Y-%m-%dT%H:%M:%fZ', created_at_ms / 1000.0, 'unixepoch')
          AS filed_at
      FROM "${backlogItems.name}"
    `,
});
