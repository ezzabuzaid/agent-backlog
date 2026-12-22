import { View } from '@eltjs/elt-sqlite';

import type { Declaration } from './warehouse.ts';

export const silverQueryGroups: Declaration = ({ ref, into }) =>
  new View({
    into,
    name: 'silver_query_groups',
    description:
      'Each search of silver_searches with its session as its group, so the searches of one session share a role. Searches of one text in several sessions are not linked.',
    columns: {
      query_id: 'The search_id of the search.',
      group_key: 'The session of the search.',
    },
    sql: `
      SELECT search_id AS query_id, session_id AS group_key
      FROM "${ref('silver_searches').name}"
      WHERE status = 'computed'
    `,
  });
