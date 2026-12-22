import { View } from '@eltjs/elt-sqlite';

import { destination } from '../destination.ts';
import duplicatePairs from './duplicate-pairs.ts';

export default new View({
  into: destination,
  name: 'silver_duplicate_groups',
  description:
    'Each item that asks in a kept pair of silver_duplicate_pairs with its group, one row for an item. Two kept pairs that share an item, as the one that asks or the one that answers, are in one group, and so is every pair that a chain of such pairs reaches, so the pairs of one piece of work share a role.',
  columns: {
    query_id: 'The item that asks, as text.',
    group_key:
      'The smallest item id among all the items of the group, those that ask and those that answer, as text.',
  },
  sql: `
      WITH RECURSIVE pairs AS MATERIALIZED (
        SELECT query_item_id, answer_item_id
        FROM "${duplicatePairs.name}"
        WHERE kept
      ),
      links AS MATERIALIZED (
        SELECT query_item_id AS item_id, answer_item_id AS linked_item_id
        FROM pairs
        UNION
        SELECT answer_item_id, query_item_id
        FROM pairs
      ),
      reached AS (
        SELECT query_item_id AS query_id, query_item_id AS item_id
        FROM pairs
        UNION
        SELECT reached.query_id, links.linked_item_id
        FROM reached
        JOIN links ON links.item_id = reached.item_id
      )
      SELECT
        CAST(query_id AS TEXT) AS query_id,
        CAST(min(item_id) AS TEXT) AS group_key
      FROM reached
      GROUP BY reached.query_id
    `,
});
