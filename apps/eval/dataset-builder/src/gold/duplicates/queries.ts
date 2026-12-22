import { View } from '@eltjs/elt-sqlite';

import { destination } from '../../destination.ts';
import backlogItems from '../../silver/backlog-items.ts';
import duplicatePairs from '../../silver/duplicate-pairs.ts';

export default new View({
  into: destination,
  name: 'gold_duplicates_queries',
  description:
    'The queries of agent-backlog-duplicates: each item that asks in silver_duplicate_pairs, one row for an item.',
  columns: {
    _id: 'The id of the item that asks, as text.',
    text: 'The title of the item that asks.',
    at: 'When the item was filed, in UTC.',
    kept: '1 when the item asks in at least one kept pair, else 0.',
    reason:
      'NULL when kept; else the reason of the item’s pairs in silver_duplicate_pairs, the alphabetically first when they differ.',
  },
  sql: `
      SELECT
        CAST(item.item_id AS TEXT) AS _id,
        item.title AS text,
        strftime('%Y-%m-%dT%H:%M:%fZ', item.created_at_ms / 1000.0, 'unixepoch')
          AS at,
        max(pair.kept) AS kept,
        CASE WHEN max(pair.kept) = 0 THEN min(pair.reason) END AS reason
      FROM "${duplicatePairs.name}" AS pair
      JOIN "${backlogItems.name}" AS item ON item.item_id = pair.query_item_id
      GROUP BY item.item_id
    `,
});
