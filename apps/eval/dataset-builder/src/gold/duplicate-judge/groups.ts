import { View } from '@eltjs/elt-sqlite';

import { destination } from '../../destination.ts';
import duplicateGroups from '../../silver/duplicate-groups.ts';
import builtPairs from './built-pairs.ts';
import recordedPairs from './recorded-pairs.ts';

export default new View({
  into: destination,
  name: 'gold_duplicate_judge_groups',
  description:
    'Each pair of agent-backlog-duplicate-judge with its group, one row for a pair. The pairs cut out of one ticket are one group, and a recorded pair is in the group that silver_duplicate_groups gives the ticket that asks, so it is on the side it has in agent-backlog-duplicates.',
  columns: {
    query_id: 'The id of the pair.',
    group_key:
      'For a built pair, the ticket it is cut out of; for a recorded pair, the group key of silver_duplicate_groups. Both are the id of a ticket, as text, and no ticket gives both.',
  },
  sql: `
      SELECT query_id, CAST(item_id AS TEXT) AS group_key
      FROM "${builtPairs.name}"
      UNION ALL
      SELECT pair.query_id, asking.group_key
      FROM "${recordedPairs.name}" AS pair
      JOIN "${duplicateGroups.name}" AS asking
        ON asking.query_id = CAST(pair.item_id AS TEXT)
    `,
});
