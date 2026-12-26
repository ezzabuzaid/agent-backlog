import { View } from '@eltjs/elt-sqlite';

import { destination } from '../../destination.ts';
import searches from '../../silver/searches.ts';
import sessions from '../../silver/sessions.ts';

// Copied from keyword-queries.ts; this copy lists the flag similar. A fix goes to both.
export default new View({
  into: destination,
  name: 'gold_search_similar_queries',
  description:
    'The meaning queries of agent-backlog-search: each search of silver_searches that an agent ran under the flag similar.',
  columns: {
    _id: 'The search_id of the search.',
    text: 'The query of the search, as the agent wrote it.',
    at: 'When the agent wrote the step of the search, in UTC.',
    reason: 'NULL: every search is published.',
    project: 'The project the search was run in; NULL when not known.',
    automated:
      '1 when an automated session ran the search, 0 when a person typed in it; NULL when not known.',
  },
  sql: `
      SELECT
        search.search_id AS _id,
        search.query AS text,
        search.at,
        NULL AS reason,
        session.project,
        session.automated
      FROM "${searches.name}" AS search
      LEFT JOIN "${sessions.name}" AS session
        ON session.session_id = search.session_id
      WHERE search.flag = 'similar'
    `,
});
