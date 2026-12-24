import { View } from '@eltjs/elt-sqlite';

import { destination } from '../../destination.ts';
import recordedPairs from './recorded-pairs.ts';

// Copied from built-qrels.ts; this copy reads the recorded pairs. A fix goes to both.
export default new View({
  into: destination,
  name: 'gold_duplicate_judge_recorded_qrels',
  description:
    'The answers of the subset recorded of agent-backlog-duplicate-judge: each kept pair of gold_duplicate_judge_recorded_pairs as one judgment.',
  columns: {
    'query-id': 'The query_id of the pair.',
    'corpus-id': 'The document_id of the pair.',
    score: 'The score of the pair.',
  },
  sql: `
      SELECT query_id AS "query-id", document_id AS "corpus-id", score
      FROM "${recordedPairs.name}"
      WHERE kept
    `,
});
