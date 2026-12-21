import { View } from '@eltjs/elt-sqlite';

import type { Declaration } from './warehouse.ts';

export const silverDuplicatePairs: Declaration = ({ ref, into }) =>
  new View({
    into,
    name: 'silver_duplicate_pairs',
    description:
      'Each backlog item whose description names a duplicate, paired with that item: the title is the query and the named item the answer. A pair is kept only when the answer is an earlier item that exists, since the task is to find an item filed before.',
    columns: {
      query_item_id: 'The item whose description names the duplicate.',
      query:
        'The title of the item; not its description, whose close notes name the answer.',
      answer_item_id: 'The item the note names.',
      kept: '1 when the pair counts as a duplicate, else 0.',
      reason:
        'NULL when kept; answer_not_earlier when the answer’s id is not below the query item’s; answer_missing when no backlog item has the answer’s id.',
    },
    sql: `
      WITH notes AS (
        SELECT item_id, named_item_id
        FROM "${ref('silver_duplicate_notes').name}"
        WHERE status = 'computed' AND named_item_id IS NOT NULL
      ),
      items AS (
        SELECT item_id, title
        FROM "${ref('silver_backlog_items').name}"
        WHERE status = 'computed'
      ),
      pairs AS (
        SELECT
          note.item_id AS query_item_id,
          asking.title AS query,
          note.named_item_id AS answer_item_id,
          CASE
            WHEN note.named_item_id >= note.item_id THEN 'answer_not_earlier'
            WHEN NOT EXISTS (
              SELECT 1 FROM items AS answer
              WHERE answer.item_id = note.named_item_id
            ) THEN 'answer_missing'
          END AS reason
        FROM notes AS note
        JOIN items AS asking ON asking.item_id = note.item_id
      )
      SELECT query_item_id, query, answer_item_id, reason IS NULL AS kept, reason
      FROM pairs
    `,
  });
