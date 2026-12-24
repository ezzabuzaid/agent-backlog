import { View } from '@eltjs/elt-sqlite';

import { destination } from '../../destination.ts';
import tickets from './tickets.ts';

export default new View({
  into: destination,
  name: 'gold_duplicate_judge_steps',
  description:
    'Each numbered step that one ticket asks for beside others, one row for a step: a part of a list that counts from 1 as "(1) ", or as "1. " or "1) " at the start of a line, and that a label of work opens, such as "Fix:" or "Steps:", since other lists hold facts, places or options, or work that is refused. Only tickets with a proven text of 8,000 characters or less.',
  columns: {
    item_id: 'The ticket of the step.',
    list: 'How the list writes its first number: (1), 1. or 1).',
    number: 'The number of the step in its list.',
    step: 'The text between the number of the step and the next number, of 40 to 600 characters and at most half of the ticket’s text. The last step of a list is not here, since nothing shows where it ends.',
  },
  // The cut before number 1 is what opens the list, and the cut before each
  // later number is the step before it. The label is a whole line or sentence:
  // of "Out of scope:" and "This was the old plan:" only the last word is a word
  // of work.
  sql: `
      WITH RECURSIVE lists(list, opens, closes) AS (
        VALUES ('(1)', '(', ') '), ('1.', char(10), '. '), ('1)', char(10), ') ')
      ),
      work_words(word) AS (
        VALUES
          ('step'), ('steps'), ('do'), ('to do'), ('todo'), ('work'), ('needed'), ('sequence'), ('plan'), ('scope'),
          ('fix'), ('fixes'), ('tasks'), ('remaining'), ('changes'), ('do instead'), ('design'), ('order')
      ),
      cuts(item_id, list, opens, closes, number, cut, rest) AS (
        SELECT item_id, list, opens, closes, -1, NULL, char(10) || text
        FROM "${tickets.name}"
        JOIN lists
        WHERE source IN ('unchanged', 'command') AND length(text) <= 8000
        UNION ALL
        SELECT
          item_id, list, opens, closes, number + 1,
          substr(rest, 1, instr(rest, opens || (number + 2) || closes) - 1),
          substr(rest, instr(rest, opens || (number + 2) || closes) + length(opens || (number + 2) || closes))
        FROM cuts
        WHERE instr(rest, opens || (number + 2) || closes) > 0
      ),
      work_lists AS MATERIALIZED (
        SELECT item_id, list
        FROM cuts
        WHERE number = 0
          AND EXISTS (
            SELECT 1 FROM work_words
            WHERE replace(rtrim(lower(cut), ' ' || char(10, 13)), char(10), '. ') GLOB '*[.!?] ' || word || ':'
          )
      ),
      steps AS (
        SELECT item_id, list, number, trim(cut, ' ,;' || char(9, 10, 13)) AS step
        FROM cuts
        WHERE number > 0
      )
      SELECT steps.item_id, steps.list, steps.number, steps.step
      FROM steps
      JOIN work_lists USING (item_id, list)
      JOIN "${tickets.name}" AS ticket USING (item_id)
      WHERE length(steps.step) BETWEEN 40 AND 600
        AND length(steps.step) * 2 <= length(ticket.text)
    `,
});
