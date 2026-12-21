import { View } from '@eltjs/elt-sqlite';

import type { Declaration } from './warehouse.ts';

export const silverQueryGroups: Declaration = ({ ref, into }) =>
  new View({
    into,
    name: 'silver_query_groups',
    description:
      'Each query, a normalized text, that a shown lookup searched, with its group: the texts linked to it through sessions with shown lookups of two of them, so every query of a group takes one role. A query with no shown lookup is not here and links nothing.',
    columns: {
      query_id: 'The normalized text of the query.',
      group_key: 'The smallest normalized text of the group of the query.',
    },
    // A label moves only to a text greater than it: the smallest text of a
    // group is below every other one, so it still reaches all of them, and the
    // labels no text keeps are not carried.
    sql: `
      WITH RECURSIVE
        shown AS MATERIALIZED (
          SELECT session_id, trajectory_id, pick_tool_call_id, pick_seq
          FROM "${ref('silver_lookups').name}"
          WHERE seen = 'shown'
        ),
        searched AS MATERIALIZED (
          SELECT DISTINCT query.session_id, query.normalized_text AS text
          FROM "${ref('silver_query_texts').name}" AS query
          JOIN shown USING (session_id, trajectory_id, pick_tool_call_id, pick_seq)
          WHERE query.status = 'computed'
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
