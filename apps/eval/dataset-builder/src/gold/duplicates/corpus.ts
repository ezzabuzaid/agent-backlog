import { View } from '@eltjs/elt-sqlite';

import { destination } from '../../destination.ts';
import backlogItems from '../../silver/backlog-items.ts';
import answerTexts from './answer-texts.ts';
import filedTexts from './filed-texts.ts';

export default new View({
  into: destination,
  name: 'gold_duplicates_corpus',
  description:
    'The corpus of agent-backlog-duplicates: each item of silver_backlog_items as one document.',
  columns: {
    _id: 'The id of the backlog item, as text.',
    title:
      'The title of the item; for an item that answers, its title in gold_duplicates_answer_texts.',
    text: 'The description of the item; for an item that answers, its text in gold_duplicates_answer_texts.',
    filed:
      'The item as a judge reads it: its corpus_text in gold_duplicates_filed_texts.',
    proven: '1 when filed is proven to be the item as it was filed, else 0.',
  },
  // Subqueries and not a join: SQLite skips a subquery when a read does not name
  // its column, and the texts are found in every recorded command.
  sql: `
      WITH filed_texts AS MATERIALIZED (
        SELECT item_id, corpus_text AS filed, proven
        FROM "${filedTexts.name}"
      )
      SELECT
        CAST(item.item_id AS TEXT) AS _id,
        coalesce(answer.title, item.title) AS title,
        coalesce(answer.text, item.description) AS text,
        (SELECT filed FROM filed_texts WHERE filed_texts.item_id = item.item_id) AS filed,
        (SELECT proven FROM filed_texts WHERE filed_texts.item_id = item.item_id) AS proven
      FROM "${backlogItems.name}" AS item
      LEFT JOIN "${answerTexts.name}" AS answer
        ON answer.item_id = item.item_id
    `,
});
