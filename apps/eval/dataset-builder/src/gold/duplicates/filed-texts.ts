import { View } from '@eltjs/elt-sqlite';

import { destination } from '../../destination.ts';
import backlogItems from '../../silver/backlog-items.ts';
import filedTickets from '../../silver/filed-tickets.ts';
import answerTexts from './answer-texts.ts';

// The form of a whole ticket is copied from ../duplicate-judge/tickets.ts,
// since a gold dataset imports no other one. A fix goes to both.
export default new View({
  into: destination,
  name: 'gold_duplicates_filed_texts',
  description:
    'The text that a judge reads of each ticket of silver_filed_tickets, one row for a ticket: its repository, its title and its text as filed, or the part of them that stands before the first form of a later note when bronze does not prove them.',
  columns: {
    item_id: 'The ticket, as silver_filed_tickets names it.',
    proven:
      '1 when all of the title and the text is proven to be as filed, as in silver_filed_tickets, else 0.',
    query_text:
      'The ticket as the one that asks: the repository, the title and the text as filed when proven is 1, else the repository and the title without its note, as corpus_text says. A ticket whose title is all note has its repository alone.',
    corpus_text:
      'The ticket as one that a search finds: the repository, the title and the text as filed, or their known opening. When neither is known, the title and the text are those of the corpus. When proven is 0, the title ends before a note that ends another ticket and that opens the title, or that closes it after a punctuation mark; "same ask as #12" is such a note too. A title that is all note is left out, and the text stays. When source is unproven, the text ends before its first line that is dated, that is closing or that ends another ticket, or before a dated status inside an earlier line. The marks of a list, a quote or a heading in front of a line do not count. A line is dated when it opens with a date after at most two words. It is closing when it opens with closed, done, fixed, shipped, resolved, duplicate, superseded, merged, folded or consolidated. It ends another ticket when one of these words stands right before the number of a ticket, or with one short word between them, such as "merged from #12"; in a title, the name of a repository can follow that word. A dated status is a status word with a date after it and at most one word between them, such as "CLOSED 2026-11-13" or "DECIDED: User 2026-11-21". The status words are the ten closing words, in capitals or with a first capital, and the labels of a note in capitals, such as NOTE, RULING and STATUS, with Update and Progress. Words of capital letters alone that stand right before it are the heading of the note and go too, when they open the line or follow a full stop, an exclamation mark or a question mark, such as "ROOT CAUSE" in "It fails. ROOT CAUSE CONFIRMED 2026-10-09".',
  },
  // instr passes only a line that can match, since GLOB with a * in front
  // takes most of the time of a read.
  // In title_notes, kept is shorter than before only when a punctuation mark
  // stands before the note, so "what was merged in #12" is no note.
  sql: `
      WITH RECURSIVE tickets AS MATERIALIZED (
        SELECT
          item_id,
          source,
          proven,
          title,
          text,
          'Repository: ' || repository AS heading,
          'Repository: ' || repository || char(10, 10) || title || char(10, 10) || text AS whole
        FROM "${filedTickets.name}"
      ),
      today AS MATERIALIZED (
        SELECT
          item.item_id,
          coalesce(answer.title, item.title) AS title,
          coalesce(answer.text, item.description) AS text
        FROM tickets
        JOIN "${backlogItems.name}" AS item ON item.item_id = tickets.item_id
        LEFT JOIN "${answerTexts.name}" AS answer ON answer.item_id = item.item_id
        WHERE tickets.source = 'unproven'
      ),
      split AS (
        SELECT item_id, 0 AS place, NULL AS line, text || char(10) AS rest
        FROM today
        UNION ALL
        SELECT
          item_id,
          place + 1,
          substr(rest, 1, instr(rest, char(10)) - 1),
          substr(rest, instr(rest, char(10)) + 1)
        FROM split
        WHERE rest <> ''
      ),
      lines AS MATERIALIZED (
        SELECT item_id, place, line
        FROM split
        WHERE place > 0
      ),
      marks(mark) AS (
        VALUES (' *_#>-[(~"''\`' || char(9))
      ),
      unmarked AS (
        SELECT
          item_id,
          place,
          mark,
          ' ' || lower(line) AS words,
          ltrim(lower(line), mark) || ' ' AS from_number
        FROM lines
        JOIN marks
      ),
      words AS (
        SELECT
          *,
          CASE
            WHEN ltrim(from_number, '0123456789') GLOB '. *'
              THEN ltrim(substr(from_number, instr(from_number, ' ')), mark) || ' '
            ELSE from_number
          END AS from_first
        FROM unmarked
      ),
      from_second AS (
        SELECT *, ltrim(substr(from_first, instr(from_first, ' ')), mark) || ' ' AS from_second
        FROM words
      ),
      from_third AS MATERIALIZED (
        SELECT *, ltrim(substr(from_second, instr(from_second, ' ')), mark) AS from_third
        FROM from_second
      ),
      dates(day) AS (
        VALUES ('[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*')
      ),
      endings(ending) AS (
        VALUES
          ('closed'), ('done'), ('fixed'), ('shipped'), ('resolved'),
          ('duplicate'), ('superseded'), ('merged'), ('folded'), ('consolidated')
      ),
      links(link) AS (
        VALUES (''), (' as'), (' by'), (' from'), (' in'), (' into'), (' of'), (' to'), (' with')
      ),
      ending_notes AS MATERIALIZED (
        SELECT ending || link || ' #' AS note
        FROM endings JOIN links
      ),
      title_words AS (
        SELECT title, 0 AS place, NULL AS word, title || ' ' AS rest
        FROM (
          SELECT title FROM tickets
          UNION
          SELECT title FROM today
        )
        WHERE title GLOB '*#[0-9]*'
        UNION ALL
        SELECT
          title,
          place + 1,
          substr(rest, 1, instr(rest, ' ') - 1),
          substr(rest, instr(rest, ' ') + 1)
        FROM title_words
        WHERE rest <> ''
      ),
      phrases AS (
        SELECT
          title,
          ltrim(lower(word), mark) AS first,
          lead(word) OVER phrase AS second,
          lead(word, 2) OVER phrase AS third,
          lead(word, 3) OVER phrase AS fourth,
          lead(word, 4) OVER phrase AS fifth,
          count(*) OVER (PARTITION BY title) - place AS words_after,
          rtrim(substr(title, 1, length(title) - length(rest) - length(ltrim(word, mark)))) AS before
        FROM title_words
        JOIN marks
        WHERE place > 0
        WINDOW phrase AS (PARTITION BY title ORDER BY place)
      ),
      title_notes AS (
        SELECT
          title,
          words_after,
          before,
          rtrim(before, ' ([{*_-–—:;,./|') AS kept,
          CASE
            WHEN first IN (SELECT ending FROM endings) THEN
              CASE
                WHEN second GLOB '#[0-9]*' THEN 1
                WHEN ' ' || lower(second) NOT IN (SELECT link FROM links) THEN NULL
                WHEN third GLOB '#[0-9]*' THEN 2
                WHEN fourth GLOB '#[0-9]*' THEN 3
              END
            WHEN first = 'same' THEN
              CASE
                WHEN lower(second) = 'as' AND third GLOB '#[0-9]*' THEN 2
                WHEN lower(third) = 'as' AND fourth GLOB '#[0-9]*' THEN 3
                WHEN lower(fourth) = 'as' AND fifth GLOB '#[0-9]*' THEN 4
              END
          END AS words_to_number
        FROM phrases
      ),
      cut_titles AS MATERIALIZED (
        SELECT title, min(kept) AS kept
        FROM title_notes
        WHERE words_to_number IS NOT NULL
          AND (kept = '' OR (kept <> before AND words_to_number = words_after))
        GROUP BY title
      ),
      ends AS MATERIALIZED (
        SELECT item_id, min(place) AS place
        FROM from_third
        JOIN dates
        WHERE from_first GLOB day
          OR from_second GLOB day
          OR from_third GLOB day
          OR EXISTS (SELECT 1 FROM endings WHERE from_first GLOB ending || '[^a-z]*')
          OR words GLOB '*#[0-9]*' AND EXISTS (
            SELECT 1 FROM ending_notes
            WHERE instr(words, note) > 0 AND words GLOB '*[^a-z]' || note || '[0-9]*'
          )
        GROUP BY item_id
      ),
      labels(label) AS (
        VALUES
          ('UPDATE'), ('Update'), ('PROGRESS'), ('Progress'), ('NOTE'), ('STATUS'),
          ('STATE'), ('SCOPE'), ('DECIDED'), ('DECISION'), ('RULING'), ('VERDICT'),
          ('CORRECTION'), ('CONFIRMED'), ('LANDED'), ('COMMITTED'), ('PASSED'),
          ('RETEST'), ('SURVEY'), ('RESEARCH'), ('PROBE')
      ),
      statuses(status) AS (
        SELECT upper(ending) FROM endings
        UNION ALL
        SELECT upper(substr(ending, 1, 1)) || substr(ending, 2) FROM endings
        UNION ALL
        SELECT label FROM labels
      ),
      mentions AS (
        SELECT item_id, place, line, status, 0 AS stop, line AS rest
        FROM lines
        JOIN statuses
        JOIN dates
        WHERE instr(line, status) > 0 AND line GLOB '*' || status || '[ :]*' || day
        UNION ALL
        SELECT
          item_id,
          place,
          line,
          status,
          stop + instr(rest, status) + length(status) - 1,
          substr(rest, instr(rest, status) + length(status))
        FROM mentions
        WHERE instr(rest, status) > 0
      ),
      after_status AS (
        SELECT
          item_id,
          place,
          rest,
          substr(line, 1, stop - length(status)) AS before,
          ltrim(rest, ' :(') AS from_next
        FROM mentions
        WHERE stop > 0
      ),
      dated_statuses AS (
        SELECT
          item_id,
          place,
          before,
          rtrim(before, ' ([{*_-–—:;,|') AS without_note,
          rtrim(rtrim(before, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ '), ' ([{*_-–—:;,|') AS without_heading,
          row_number() OVER (PARTITION BY item_id ORDER BY place, length(before)) AS nth
        FROM after_status
        JOIN dates
        WHERE before NOT GLOB '*[A-Za-z]'
          AND rest GLOB '[ :]*'
          AND (
            from_next GLOB day
            OR substr(from_next, instr(from_next, ' ') + 1) GLOB day
          )
      ),
      noted AS MATERIALIZED (
        SELECT
          item_id,
          place,
          iif(
            without_heading = ''
              OR substr(before, length(without_heading), 2) GLOB '[.!?][^A-Z]',
            without_heading,
            without_note
          ) AS kept
        FROM dated_statuses
        WHERE nth = 1
      ),
      kept AS MATERIALIZED (
        SELECT
          lines.item_id,
          trim(
            string_agg(
              iif(lines.place = noted.place, noted.kept, line),
              char(10) ORDER BY lines.place
            ),
            char(10)
          ) AS text
        FROM lines
        LEFT JOIN ends ON ends.item_id = lines.item_id
        LEFT JOIN noted ON noted.item_id = lines.item_id
        WHERE (ends.place IS NULL OR lines.place < ends.place)
          AND (noted.place IS NULL OR lines.place <= noted.place)
        GROUP BY lines.item_id
      )
      SELECT
        tickets.item_id,
        tickets.proven,
        CASE
          WHEN tickets.proven THEN whole
          ELSE concat_ws(char(10, 10), heading, nullif(coalesce(asked.kept, tickets.title), ''))
        END AS query_text,
        CASE
          WHEN tickets.proven THEN whole
          ELSE concat_ws(
            char(10, 10),
            heading,
            nullif(coalesce(found.kept, today.title, tickets.title), ''),
            nullif(CASE tickets.source WHEN 'unproven' THEN kept.text ELSE tickets.text END, '')
          )
        END AS corpus_text
      FROM tickets
      LEFT JOIN today ON today.item_id = tickets.item_id
      LEFT JOIN kept ON kept.item_id = tickets.item_id
      LEFT JOIN cut_titles AS asked ON asked.title = tickets.title
      LEFT JOIN cut_titles AS found ON found.title = coalesce(today.title, tickets.title)
    `,
});
