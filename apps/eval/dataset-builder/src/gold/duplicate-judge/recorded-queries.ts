import { View } from '@eltjs/elt-sqlite';

import { destination } from '../../destination.ts';
import recordedPairs from './recorded-pairs.ts';

// Copied from built-queries.ts; this copy reads the recorded pairs. A fix goes to both.
export default new View({
  into: destination,
  name: 'gold_duplicate_judge_recorded_queries',
  description:
    'The queries of the subset recorded of agent-backlog-duplicate-judge: each pair of gold_duplicate_judge_recorded_pairs as one query.',
  columns: {
    _id: 'The query_id of the pair.',
    text: 'The query of the pair.',
    at: 'The filed_at of the pair.',
    kept: '1 when the pair is published, else 0.',
    reason: 'Why the pair is not published; NULL when kept.',
  },
  sql: `
      SELECT query_id AS _id, query AS text, filed_at AS at, kept, reason
      FROM "${recordedPairs.name}"
    `,
});
