import { View } from '@eltjs/elt-sqlite';

import type { Declaration } from './warehouse.ts';

export const silverBacklogItems: Declaration = ({ ref, into }) =>
  new View({
    into,
    name: 'silver_backlog_items',
    description:
      'Each backlog item of bronze with the facts of it that silver views join.',
    columns: {
      item_id: 'The backlog item, as bronze backlog_items names it.',
      title: 'The title of the item.',
      created_at_ms:
        'When the item was filed, in milliseconds since the epoch.',
    },
    sql: `
      SELECT id AS item_id, title, created_at_ms
      FROM "${ref('backlog_items').name}"
    `,
  });
