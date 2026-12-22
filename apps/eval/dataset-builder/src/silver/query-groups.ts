import { View } from '@eltjs/elt-sqlite';

import { destination } from '../destination.ts';
import searches from './searches.ts';

export default new View({
  into: destination,
  name: 'silver_query_groups',
  description:
    'Each search of silver_searches with its session as its group, so the searches of one session share a role. Searches of one text in several sessions are not linked.',
  columns: {
    query_id: 'The search_id of the search.',
    group_key: 'The session of the search.',
  },
  sql: `
      SELECT search_id AS query_id, session_id AS group_key
      FROM "${searches.name}"
      WHERE status = 'computed'
    `,
});
