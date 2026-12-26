import { View } from '@eltjs/elt-sqlite';

import { destination } from '../../destination.ts';
import backlogItems from '../../silver/backlog-items.ts';
import duplicatePairs from '../../silver/duplicate-pairs.ts';
import filedTexts from './filed-texts.ts';

// Copied to merged-later-queries.ts; that copy lists the merged pairs, and has
// no text for a judge. A fix goes to both.
export default new View({
  into: destination,
  name: 'gold_duplicates_queries',
  description:
    'The queries of the subset duplicate of agent-backlog-duplicates: each item that asks in a duplicate pair of silver_duplicate_pairs, one row for an item.',
  columns: {
    _id: 'The id of the item that asks, as text.',
    text: 'The title of the item that asks.',
    at: 'When the item was filed, in UTC.',
    reason:
      'NULL when the item asks in at least one kept duplicate pair; else the reason of the item’s duplicate pairs in silver_duplicate_pairs, the alphabetically first when they differ.',
    filed:
      'The item as a judge reads it: its query_text in gold_duplicates_filed_texts.',
    proven: '1 when filed is proven to be the item as it was filed, else 0.',
  },
  // Subqueries and not a join: SQLite skips a subquery when a read does not name
  // its column, and the texts are found in every recorded command.
  sql: `
      WITH filed_texts AS MATERIALIZED (
        SELECT item_id, query_text AS filed, proven
        FROM "${filedTexts.name}"
      ),
      asking AS (
        SELECT
          query_item_id AS item_id,
          CASE WHEN max(kept) = 0 THEN min(reason) END AS reason
        FROM "${duplicatePairs.name}"
        WHERE kind = 'duplicate'
        GROUP BY query_item_id
      )
      SELECT
        CAST(item.item_id AS TEXT) AS _id,
        item.title AS text,
        item.filed_at AS at,
        asking.reason,
        (SELECT filed FROM filed_texts WHERE filed_texts.item_id = item.item_id) AS filed,
        (SELECT proven FROM filed_texts WHERE filed_texts.item_id = item.item_id) AS proven
      FROM asking
      JOIN "${backlogItems.name}" AS item USING (item_id)
    `,
});
