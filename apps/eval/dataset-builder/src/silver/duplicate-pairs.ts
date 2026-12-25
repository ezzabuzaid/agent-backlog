import { View } from '@eltjs/elt-sqlite';

import {
  backlogItems as bronzeItems,
  completedInto,
} from '../bronze/agent-backlog.ts';
import { destination } from '../destination.ts';
import backlogItems from './backlog-items.ts';
import duplicateNotes from './duplicate-notes.ts';

export default new View({
  into: destination,
  name: 'silver_duplicate_pairs',
  description:
    'Each backlog item that ended in another one with that item, one row for a pair, or two when each of the two ended in the other: the title of one is the query and the other is the answer. The backlog records which item an item was completed into. Its note in silver_duplicate_notes says it only for an item that is done and has no such record, and not when the other item has one that names it. The item that ended asks; when it is a duplicate of a later item, the later item asks and the item that ended answers. A pair is kept only when the answer is an earlier item that exists, since the task is to find an item filed before, and the query does not name it.',
  columns: {
    query_item_id:
      'The item that asks: the one that ended in the other, or the later item that an earlier one is a duplicate of.',
    query:
      'The title of the item that asks; not its description, whose close notes can name the answer.',
    answer_item_id:
      'The item that answers: the one the other ended in, or the one that ended when the item it is a duplicate of asks.',
    kind: 'How the item ended in the other: duplicate, when the two are the same work (a same_work note), or merged, when the other took over its work (a taken_over note); duplicate when two items give the same row and one of them is a duplicate.',
    kept: '1 when the pair counts, else 0.',
    reason:
      'NULL when kept; answer_missing when no backlog item has the answer’s id; answer_not_earlier when the answer’s id is not below the query item’s; query_names_answer when the query holds # and the answer’s id, since who filed it had found the answer already.',
  },
  sql: `
      WITH items AS (
        SELECT item_id, title
        FROM "${backlogItems.name}"
      ),
      ended AS (
        SELECT item_id, into_item_id, kind
        FROM "${completedInto.name}"
        UNION ALL
        SELECT item_id, named_item_id, iif(note_kind = 'same_work', 'duplicate', 'merged')
        FROM "${duplicateNotes.name}"
        WHERE item_id NOT IN (SELECT item_id FROM "${completedInto.name}")
          AND (named_item_id, item_id) NOT IN (SELECT item_id, into_item_id FROM "${completedInto.name}")
          AND item_id IN (SELECT id FROM "${bronzeItems.name}" WHERE status = 'done')
      ),
      directed AS (
        SELECT
          item_id,
          into_item_id,
          kind,
          kind = 'duplicate'
            AND into_item_id > item_id
            AND into_item_id IN (SELECT item_id FROM items) AS into_item_asks
        FROM ended
      ),
      pairs AS (
        SELECT
          iif(into_item_asks, into_item_id, item_id) AS query_item_id,
          iif(into_item_asks, item_id, into_item_id) AS answer_item_id,
          iif(max(kind = 'duplicate'), 'duplicate', 'merged') AS kind
        FROM directed
        GROUP BY 1, 2
      ),
      judged AS (
        SELECT
          pair.query_item_id,
          asking.title AS query,
          pair.answer_item_id,
          pair.kind,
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
      SELECT query_item_id, query, answer_item_id, kind, reason IS NULL AS kept, reason
      FROM judged
    `,
});
