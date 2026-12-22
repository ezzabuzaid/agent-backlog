import { View } from '@eltjs/elt-sqlite';

import { destination } from '../../destination.ts';
import searches from '../../silver/searches.ts';

export default new View({
  into: destination,
  name: 'gold_search_keyword_queries',
  description:
    'The keyword queries of agent-backlog-search: each search of silver_searches that an agent ran under the flag search.',
  columns: {
    _id: 'The search_id of the search.',
    text: 'The query of the search, as the agent wrote it.',
    at: 'When the agent wrote the step of the search, in UTC.',
    kept: '1 when the query is published, else 0; every search is kept.',
    reason: 'Why the query is not published; NULL when kept.',
  },
  sql: `
      SELECT search_id AS _id, query AS text, at, 1 AS kept, NULL AS reason
      FROM "${searches.name}"
      WHERE status = 'computed' AND flag = 'search'
    `,
});
