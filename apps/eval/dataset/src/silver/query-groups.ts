import { View } from '@eltjs/elt-sqlite';

import type { Declaration } from './warehouse.ts';

export const silverQueryGroups: Declaration = ({ ref, into }) =>
  new View({
    into,
    name: 'silver_query_groups',
    description:
      'Each query, a normalized text, with its group: the texts linked to it through sessions that searched two of them, so every query of a group takes one role.',
    columns: {
      query_id: 'The normalized text of the query.',
      group_key: 'The smallest normalized text of the group of the query.',
    },
    // A label moves only to a text greater than it: the smallest text of a
    // group is below every other one, so it still reaches all of them, and the
    // labels no text keeps are not carried.
    sql: `
      WITH RECURSIVE
        searched AS (
          SELECT DISTINCT session_id, normalized_text AS text
          FROM "${ref('silver_query_texts').name}"
          WHERE status = 'computed'
        ),
        reached(text, label) AS (
          SELECT DISTINCT text, text FROM searched
          UNION
          SELECT linked.text, reached.label
          FROM reached
          JOIN searched AS here ON here.text = reached.text
          JOIN searched AS linked ON linked.session_id = here.session_id
          WHERE linked.text > reached.label
        )
      SELECT text AS query_id, MIN(label) AS group_key
      FROM reached
      GROUP BY text
    `,
  });
