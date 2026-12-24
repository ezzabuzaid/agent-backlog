import { View } from '@eltjs/elt-sqlite';

import { destination } from '../../destination.ts';
import backlogItems from '../../silver/backlog-items.ts';
import duplicatePairs from '../../silver/duplicate-pairs.ts';
import tickets from './tickets.ts';

export default new View({
  into: destination,
  name: 'gold_duplicate_judge_recorded_pairs',
  description:
    'Each kept same_work pair of silver_duplicate_pairs as the judge reads it, one row for a pair.',
  columns: {
    query_id:
      'The id of the pair: the id of the ticket that asks, a hyphen, and the id of the ticket that answers.',
    item_id: 'The ticket that asks.',
    query:
      'The whole ticket that asks, as gold_duplicate_judge_tickets gives it.',
    document_id: 'The id of the ticket that answers, as text.',
    document:
      'The whole ticket that answers, as gold_duplicate_judge_tickets gives it.',
    score: '1, since the pair is a duplicate.',
    filed_at: 'When the ticket that asks was filed, in UTC.',
    kept: '1 when the filed text of both tickets is proven whole, else 0.',
    reason:
      'NULL when kept; else text_not_proven, since a cut text can lose the sentence that decides, and the text of today can name the other ticket.',
  },
  sql: `
      WITH pairs AS (
        SELECT
          pair.query_item_id AS item_id,
          pair.answer_item_id,
          asking.whole AS query,
          answering.whole AS document,
          asking.source IN ('unchanged', 'command')
            AND answering.source IN ('unchanged', 'command') AS kept
        FROM "${duplicatePairs.name}" AS pair
        JOIN "${tickets.name}" AS asking ON asking.item_id = pair.query_item_id
        JOIN "${tickets.name}" AS answering ON answering.item_id = pair.answer_item_id
        WHERE pair.kept AND pair.note_kind = 'same_work'
      )
      SELECT
        pairs.item_id || '-' || pairs.answer_item_id AS query_id,
        pairs.item_id,
        pairs.query,
        CAST(pairs.answer_item_id AS TEXT) AS document_id,
        pairs.document,
        1 AS score,
        item.filed_at,
        pairs.kept,
        iif(pairs.kept, NULL, 'text_not_proven') AS reason
      FROM pairs
      JOIN "${backlogItems.name}" AS item USING (item_id)
    `,
});
