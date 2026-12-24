import { View } from '@eltjs/elt-sqlite';

import { destination } from '../../destination.ts';
import builtPairs from './built-pairs.ts';

// Copied to recorded-qrels.ts, which reads the recorded pairs. A fix goes to both.
export default new View({
  into: destination,
  name: 'gold_duplicate_judge_built_qrels',
  description:
    'The answers of the subset built of agent-backlog-duplicate-judge: each kept pair of gold_duplicate_judge_built_pairs as one judgment.',
  columns: {
    'query-id': 'The query_id of the pair.',
    'corpus-id': 'The document_id of the pair.',
    score: 'The score of the pair.',
  },
  sql: `
      SELECT query_id AS "query-id", document_id AS "corpus-id", score
      FROM "${builtPairs.name}"
      WHERE kept
    `,
});
