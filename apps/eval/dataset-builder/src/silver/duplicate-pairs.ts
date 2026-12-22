import { View } from '@eltjs/elt-sqlite';

import { destination } from '../destination.ts';
import backlogItems from './backlog-items.ts';
import duplicateNotes from './duplicate-notes.ts';

export default new View({
  into: destination,
  name: 'silver_duplicate_pairs',
  description:
    'Each two backlog items that a duplicate note pairs, one row for a pair: the title of one is the query and the other is the answer. The item with the note asks; when it says it is the same work as a later item, the later item asks and the item with the note answers. A pair is kept only when the answer is an earlier item that exists, since the task is to find an item filed before, and the query does not name it.',
  columns: {
    query_item_id:
      'The item that asks: the one with the note, or the later item that a same_work note names.',
    query:
      'The title of the item that asks; not its description, whose close notes name the answer.',
    answer_item_id:
      'The item that answers: the one the note names, or the one with the note when the item it names asks.',
    kept: '1 when the pair counts as a duplicate, else 0.',
    reason:
      'NULL when kept; answer_missing when no backlog item has the answer’s id; answer_not_earlier when the answer’s id is not below the query item’s; query_names_answer when the query holds # and the answer’s id, since who filed it had found the answer already.',
  },
  sql: `
      WITH items AS (
        SELECT item_id, title
        FROM "${backlogItems.name}"
      ),
      notes AS (
        SELECT
          item_id,
          named_item_id,
          note_kind = 'same_work'
            AND named_item_id > item_id
            AND named_item_id IN (SELECT item_id FROM items) AS named_item_asks
        FROM "${duplicateNotes.name}"
        WHERE status = 'computed' AND named_item_id IS NOT NULL
      ),
      pairs AS (
        SELECT item_id AS query_item_id, named_item_id AS answer_item_id
        FROM notes
        WHERE NOT named_item_asks
        UNION
        SELECT named_item_id, item_id
        FROM notes
        WHERE named_item_asks
      ),
      judged AS (
        SELECT
          pair.query_item_id,
          asking.title AS query,
          pair.answer_item_id,
          CASE
            WHEN pair.answer_item_id NOT IN (SELECT item_id FROM items)
              THEN 'answer_missing'
            WHEN pair.answer_item_id >= pair.query_item_id
              THEN 'answer_not_earlier'
            WHEN asking.title || ' ' GLOB
              '*#' || pair.answer_item_id || '[^0-9]*'
              THEN 'query_names_answer'
          END AS reason
        FROM pairs AS pair
        JOIN items AS asking ON asking.item_id = pair.query_item_id
      )
      SELECT query_item_id, query, answer_item_id, reason IS NULL AS kept, reason
      FROM judged
    `,
});
