import { View } from '@eltjs/elt-sqlite';

import { destination } from '../../destination.ts';
import duplicatePairs from '../../silver/duplicate-pairs.ts';

// Copied from qrels.ts; this copy lists the pairs of a taken_over note. A fix goes to both.
export default new View({
  into: destination,
  name: 'gold_duplicates_merged_later_qrels',
  description:
    'The answers of the subset merged-later of agent-backlog-duplicates: each kept taken_over pair of silver_duplicate_pairs as one judgment.',
  columns: {
    'query-id': 'The id of the item that asks, as text.',
    'corpus-id': 'The id of the item that answers, as text.',
    score: '1, since the item that answers took over the one that asks.',
  },
  sql: `
      SELECT
        CAST(query_item_id AS TEXT) AS "query-id",
        CAST(answer_item_id AS TEXT) AS "corpus-id",
        1 AS score
      FROM "${duplicatePairs.name}"
      WHERE kept AND note_kind = 'taken_over'
    `,
});
