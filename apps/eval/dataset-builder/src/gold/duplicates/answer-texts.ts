import { View } from '@eltjs/elt-sqlite';

import { destination } from '../../destination.ts';
import backlogItems from '../../silver/backlog-items.ts';
import duplicatePairs from '../../silver/duplicate-pairs.ts';

export default new View({
  into: destination,
  name: 'gold_duplicates_answer_texts',
  description:
    'Each backlog item that answers a kept pair of silver_duplicate_pairs, one row for an item, with the title and the text it has in the corpus, which do not name the items that ask for it.',
  columns: {
    item_id: 'The item that answers.',
    title:
      'The title of the item without each clause, up to a semicolon, that names an item that asks for it. It is empty when the title has no other clause.',
    text: 'The description of the item without each line that names an item that asks for it, since that line was written after the item that asks and gives the answer away. It is empty when the description has no other line.',
  },
  // Lines and not sentences: what was merged in from the item that asks stands
  // on the line of its number.
  sql: `
      WITH RECURSIVE pairs AS MATERIALIZED (
        SELECT answer_item_id AS item_id, query_item_id
        FROM "${duplicatePairs.name}"
        WHERE kept
      ),
      answers AS MATERIALIZED (
        SELECT item_id, title, description
        FROM "${backlogItems.name}"
        WHERE item_id IN (SELECT item_id FROM pairs)
      ),
      split AS (
        SELECT item_id, 'title' AS field, '; ' AS break, 0 AS place, NULL AS part, title || '; ' AS rest
        FROM answers
        UNION ALL
        SELECT item_id, 'text', char(10), 0, NULL, description || char(10)
        FROM answers
        UNION ALL
        SELECT
          item_id, field, break, place + 1,
          substr(rest, 1, instr(rest, break) - 1),
          substr(rest, instr(rest, break) + length(break))
        FROM split
        WHERE rest <> ''
      ),
      left_in AS (
        SELECT item_id, field, break, place, part
        FROM split
        WHERE place > 0
          AND NOT EXISTS (
            SELECT 1 FROM pairs
            WHERE pairs.item_id = split.item_id
              AND split.part || ' ' GLOB '*#' || pairs.query_item_id || '[^0-9]*'
          )
      )
      SELECT
        answers.item_id,
        coalesce(string_agg(part, break ORDER BY place) FILTER (WHERE field = 'title'), '') AS title,
        coalesce(string_agg(part, break ORDER BY place) FILTER (WHERE field = 'text'), '') AS text
      FROM answers
      LEFT JOIN left_in ON left_in.item_id = answers.item_id
      GROUP BY answers.item_id
    `,
});
