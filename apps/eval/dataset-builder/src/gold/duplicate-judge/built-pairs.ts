import { View } from '@eltjs/elt-sqlite';

import { destination } from '../../destination.ts';
import backlogItems from '../../silver/backlog-items.ts';
import duplicatePairs from '../../silver/duplicate-pairs.ts';
import steps from './steps.ts';
import tickets from './tickets.ts';

export default new View({
  into: destination,
  name: 'gold_duplicate_judge_built_pairs',
  description:
    'Each pair that can be cut out of one ticket so that its answer is known without a reader, one row for a pair. A ticket with two unlike steps gives three pairs, and another ticket whose title is about its text gives one. Only tickets up to 10415, the last one filed when the draw was read, with a proven text of 8,000 characters or less, that are in no row of silver_duplicate_pairs.',
  columns: {
    query_id:
      'The id of the pair: the id of the ticket and the part of the set, which is step-in-whole, whole-in-step, two-steps or title-own-text.',
    item_id: 'The ticket that the pair is cut out of.',
    query:
      'The text that is about to be filed, below the name of its repository.',
    document_id:
      'The id of the text that exists: the id of the ticket and whole, text or step- with the number of the step.',
    document: 'The text that exists, below the name of its repository.',
    score:
      '1 when the text that exists asks for all of the query: the whole ticket for one of its steps, or its own text for a title. 0 when it asks for a part of it (a step for the whole ticket) or for something else (another step).',
    filed_at: 'When the ticket was filed, in UTC.',
    kept: '1 when the pair is one of the set, else 0.',
    reason:
      'NULL when kept; label_doubtful when a reader of the dev tickets found that an answer 0 of the ticket may not hold; near_copy when a step that the ticket gives, or its title, is that of an earlier ticket, on either side; not_drawn when 20 other tickets of its side come before it in the draw, or when the other side has no ticket at its place, so that both sides get as many.',
  },
  // The draw was read on 2026-12-25, over tickets up to 10415, filed on
  // 2026-12-24. Ids count up as tickets are filed, so a later ticket stays out: it
  // could take the place of one that was read. A drawn ticket that a link or a
  // note puts in a known pair leaves the draw, and another one takes its place, so
  // the new pairs are read before an upload.
  // card.md says why each ticket of doubtful is there.
  // Two wordings are equal when they are the same after lower(), which folds the
  // letters A to Z, and with no white space at the ends (the steps have none).
  // Each table is named as few times as can be: SQLite expands a view again at each
  // name, and refuses a statement that grows past its limit.
  // The share of a phrase in a text is that of its words of 4 characters or
  // more that stand in the text. json_each splits the phrase at its spaces.
  // whole-in-step takes the second of the two steps, since the first one of a
  // list is more often the core of the ticket.
  sql: `
      WITH doubtful(item_id) AS (
        VALUES (3907), (4509), (8256), (8292)
      ),
      usable AS MATERIALIZED (
        SELECT item_id, title, text, heading, whole, side, draw
        FROM "${tickets.name}"
        WHERE item_id <= 10415
          AND proven
          AND length(text) <= 8000
          AND item_id NOT IN (
            SELECT value
            FROM "${duplicatePairs.name}"
            JOIN json_each(json_array(query_item_id, answer_item_id))
          )
      ),
      steps AS MATERIALIZED (
        SELECT item_id, list, number, list || number AS name, step
        FROM "${steps.name}"
        WHERE item_id IN (SELECT item_id FROM usable)
      ),
      phrases(item_id, name, phrase) AS MATERIALIZED (
        SELECT item_id, 'title', title FROM usable
        UNION ALL
        SELECT item_id, name, step FROM steps
      ),
      words AS MATERIALIZED (
        SELECT DISTINCT item_id, name, trim(value, '.,:;()[]{}"''') AS word
        FROM phrases
        JOIN json_each('[' || replace(json_quote(lower(replace(phrase, char(10), ' '))), ' ', '","') || ']')
        WHERE length(trim(value, '.,:;()[]{}"''')) >= 4
      ),
      texts(item_id, name, text) AS (
        SELECT item_id, 'text', lower(text) FROM usable
        UNION ALL
        SELECT item_id, name, lower(step) FROM steps
      ),
      shares AS MATERIALIZED (
        SELECT item_id, words.name AS phrase, texts.name AS text, avg(instr(texts.text, words.word) > 0) AS share
        FROM words
        JOIN texts USING (item_id)
        WHERE words.name = 'title' OR texts.name NOT IN ('text', words.name)
        GROUP BY item_id, words.name, texts.name
      ),
      own_steps AS MATERIALIZED (
        SELECT steps.item_id, steps.list, steps.number, steps.name, steps.step, coalesce(shares.share, 0) AS title_share
        FROM steps
        LEFT JOIN shares
          ON shares.item_id = steps.item_id AND shares.phrase = 'title' AND shares.text = steps.name
        WHERE coalesce(shares.share, 0) < 0.5
      ),
      step_pairs AS (
        SELECT
          one.item_id,
          one.number AS one_number, one.step AS one_step,
          other.number AS other_number, other.step AS other_step,
          row_number() OVER (
            PARTITION BY one.item_id
            ORDER BY one.title_share + other.title_share, one.list, one.number, other.number
          ) AS place
        FROM own_steps AS one
        JOIN own_steps AS other
          ON other.item_id = one.item_id AND other.list = one.list AND other.number > one.number
        WHERE NOT EXISTS (
          SELECT 1 FROM shares
          WHERE shares.item_id = one.item_id
            AND (shares.phrase, shares.text) IN (VALUES (one.name, other.name), (other.name, one.name))
            AND shares.share >= 0.3
        )
      ),
      step_tickets AS MATERIALIZED (
        SELECT item_id, one_number, one_step, other_number, other_step
        FROM step_pairs
        WHERE place = 1
      ),
      title_tickets AS (
        SELECT usable.item_id, usable.title
        FROM usable
        JOIN shares
          ON shares.item_id = usable.item_id AND shares.phrase = 'title' AND shares.text = 'text'
        WHERE shares.share >= 0.5
          AND length(usable.text) >= 200
          AND length(usable.title) >= 30
          AND usable.title GLOB '* * * * *'
          AND usable.item_id NOT IN (SELECT item_id FROM step_tickets)
      ),
      chosen(item_id, cut, wording) AS (
        SELECT item_id, 'steps', lower(value)
        FROM step_tickets
        JOIN json_each(json_array(one_step, other_step))
        UNION ALL
        SELECT item_id, 'title', lower(trim(title)) FROM title_tickets
      ),
      candidates AS (
        SELECT
          item_id,
          cut,
          CASE
            WHEN item_id IN (SELECT item_id FROM doubtful) THEN 'label_doubtful'
            WHEN min(oldest) < item_id THEN 'near_copy'
          END AS reason
        FROM (
          SELECT item_id, cut, min(item_id) OVER (PARTITION BY cut, wording) AS oldest
          FROM chosen
        )
        GROUP BY item_id, cut
      ),
      placed AS (
        SELECT
          candidates.item_id, candidates.cut, candidates.reason,
          row_number() OVER (PARTITION BY candidates.cut, candidates.reason, usable.side ORDER BY usable.draw) AS place
        FROM candidates
        JOIN usable USING (item_id)
      ),
      drawn AS MATERIALIZED (
        SELECT
          item_id,
          CASE
            WHEN reason IS NOT NULL THEN reason
            WHEN place > 20 OR count(*) OVER (PARTITION BY cut, reason, place) < 2 THEN 'not_drawn'
          END AS reason
        FROM placed
      ),
      pairs(item_id, part, query, answer, document, score) AS (
        SELECT item_id, 'step-in-whole', heading || one_step, 'whole', whole, 1
        FROM step_tickets JOIN usable USING (item_id)
        UNION ALL
        SELECT item_id, 'whole-in-step', whole, 'step-' || other_number, heading || other_step, 0
        FROM step_tickets JOIN usable USING (item_id)
        UNION ALL
        SELECT item_id, 'two-steps', heading || one_step, 'step-' || other_number, heading || other_step, 0
        FROM step_tickets JOIN usable USING (item_id)
        UNION ALL
        SELECT item_id, 'title-own-text', heading || usable.title, 'text', heading || text, 1
        FROM title_tickets JOIN usable USING (item_id)
      )
      SELECT
        pairs.item_id || '-' || pairs.part AS query_id,
        pairs.item_id,
        pairs.query,
        pairs.item_id || '-' || pairs.answer AS document_id,
        pairs.document,
        pairs.score,
        item.filed_at,
        drawn.reason IS NULL AS kept,
        drawn.reason
      FROM pairs
      JOIN drawn USING (item_id)
      JOIN "${backlogItems.name}" AS item USING (item_id)
    `,
});
