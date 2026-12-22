import { View } from '@eltjs/elt-sqlite';

import { destination } from '../../destination.ts';
import backlogItems from '../../silver/backlog-items.ts';
import answerTexts from './answer-texts.ts';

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
  },
  sql: `
      SELECT
        CAST(item.item_id AS TEXT) AS _id,
        coalesce(answer.title, item.title) AS title,
        coalesce(answer.text, item.description) AS text
      FROM "${backlogItems.name}" AS item
      LEFT JOIN "${answerTexts.name}" AS answer
        ON answer.item_id = item.item_id AND answer.status = 'computed'
    `,
});
