import { View } from '@eltjs/elt-sqlite';

import { destination } from '../../destination.ts';
import backlogItems from '../../silver/backlog-items.ts';
import duplicatePairs from '../../silver/duplicate-pairs.ts';

export default new View({
  into: destination,
  name: 'gold_duplicates_answers',
  description:
    'Each backlog item that answers a kept pair of silver_duplicate_pairs, one row for an item, with the items that ask for it.',
  columns: {
    item_id: 'The item that answers.',
    title: 'The title of the item, as bronze holds it.',
    description: 'The description of the item, as bronze holds it.',
    query_item_ids:
      'The ids of the items that ask for it, as a JSON array in ascending order.',
  },
  sql: `
      SELECT
        item.item_id,
        item.title,
        item.description,
        json_group_array(pair.query_item_id ORDER BY pair.query_item_id)
          AS query_item_ids
      FROM "${duplicatePairs.name}" AS pair
      JOIN "${backlogItems.name}" AS item ON item.item_id = pair.answer_item_id
      WHERE pair.kept
      GROUP BY item.item_id
    `,
});
