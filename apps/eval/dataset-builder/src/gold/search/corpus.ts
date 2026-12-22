import { View } from '@eltjs/elt-sqlite';

import { destination } from '../../destination.ts';
import backlogItems from '../../silver/backlog-items.ts';

export default new View({
  into: destination,
  name: 'gold_search_corpus',
  description:
    'The corpus of agent-backlog-search: each item of silver_backlog_items as one document.',
  columns: {
    _id: 'The id of the backlog item, as text.',
    title: 'The title of the item.',
    text: 'The description of the item.',
  },
  sql: `
      SELECT CAST(item_id AS TEXT) AS _id, title, description AS text
      FROM "${backlogItems.name}"
    `,
});
