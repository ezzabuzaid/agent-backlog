import { View } from '@eltjs/elt-sqlite';

import { destination } from '../destination.ts';
import backlogItems from './backlog-items.ts';

export default new View({
  into: destination,
  name: 'silver_duplicate_notes',
  description:
    'Each backlog item whose description names an item as the same work or as the one that took it over, one row for an item, with its first such note. A note counts when it speaks of its own item: it opens its sentence, after no more than closing words, a date or a bracketed remark, or its sentence starts with Closed and has no "not" and no other item before it.',
  columns: {
    item_id: 'The backlog item with the note.',
    named_item_id: 'The item the note names.',
    note_kind:
      'What the note says of the two items: same_work (duplicate of, dup of or same as #N) or taken_over (superseded by, merged or folded into, subsumed by, replaced by or covered by #N).',
  },
  // A possessive ("#3753's rule") names a part of an item, and "Not folded into
  // #8665" denies the note, so neither counts.
  // A full stop or a semicolon in a bracketed remark ends no sentence, but the
  // guards need its words: "Closed by the sibling (#8), which was merged into #5".
  // In a remark that is itself the note it does end one: "Closed (not urgent;
  // duplicate of #682)".
  // json_each splits the description at each opening bracket.
  sql: `
      WITH RECURSIVE phrases(phrase, note_kind) AS (
        VALUES
          ('dup of ', 'same_work'), ('duplicate of ', 'same_work'), ('same as ', 'same_work'), ('the same as ', 'same_work'),
          ('superseded by ', 'taken_over'), ('replaced by ', 'taken_over'),
          ('merged into ', 'taken_over'), ('folded into ', 'taken_over'),
          ('subsumed by ', 'taken_over'), ('subsumed into ', 'taken_over'), ('subsumed in ', 'taken_over'),
          ('covered by ', 'taken_over'), ('covered in ', 'taken_over')
      ),
      openers(opener, width) AS (
        VALUES
          ('closed*', 6), ('done*', 4), ('as a*', 4), ('[:,]*', 1),
          ('[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*', 10), ('(*)*', NULL)
      ),
      pieces(item_id, place, piece, remark) AS (
        SELECT item_id, key, value, substr(value, 1, instr(value, ')') - 1)
        FROM "${backlogItems.name}"
        JOIN json_each(replace(json_array(description), '(', '","'))
        WHERE EXISTS (SELECT 1 FROM phrases WHERE instr(lower(description), phrase || '#') > 0)
      ),
      descriptions(item_id, description) AS (
        SELECT item_id, string_agg(
          CASE
            WHEN place > 0 AND instr(remark, char(10)) = 0
              AND NOT EXISTS (SELECT 1 FROM phrases WHERE ' ' || lower(remark) GLOB '*[^a-z0-9_]' || phrase || '#[0-9]*')
              THEN replace(replace(remark, '.', ','), ';', ',') || substr(piece, length(remark) + 1)
            ELSE piece
          END, '(' ORDER BY place)
        FROM pieces
        GROUP BY item_id
      ),
      sentences(item_id, place, sentence, rest) AS (
        SELECT item_id, 0, NULL,
          replace(replace(replace(replace(description, char(13), ' '), char(9), ' '), '. ', '.' || char(10)), '; ', ';' || char(10)) || char(10)
        FROM descriptions
        UNION ALL
        SELECT item_id, place + 1,
          CASE place WHEN 0 THEN substr(rest, 1, instr(rest, char(10)) - 1) ELSE ltrim(substr(rest, 1, instr(rest, char(10)) - 1)) END,
          substr(rest, instr(rest, char(10)) + 1)
        FROM sentences
        WHERE rest <> ''
      ),
      mentions(item_id, place, at, before, after) AS (
        SELECT item_id, place, 0, '', sentence FROM sentences WHERE instr(sentence, '#') > 0
        UNION ALL
        SELECT item_id, place, at + instr(after, '#'),
          before || lower(substr(after, 1, instr(after, '#'))),
          substr(after, instr(after, '#') + 1)
        FROM mentions
        WHERE instr(after, '#') > 0
      ),
      notes AS (
        SELECT item_id, place, at, note_kind, CAST(after AS INTEGER) AS named_item_id,
          substr(before, 1, length(before) - length(phrase) - 1) AS opening
        FROM mentions
        JOIN phrases ON before GLOB '*' || phrase || '#'
        WHERE after GLOB '[0-9]*' AND ltrim(after, '0123456789') NOT GLOB '[''’]s*'
      ),
      opened(item_id, place, at, left_over) AS (
        SELECT item_id, place, at, opening FROM notes WHERE opening NOT GLOB '*[a-z0-9_]'
        UNION
        SELECT item_id, place, at, ltrim(substr(left_over, 1 + coalesce(width, instr(left_over, ')'))))
        FROM opened
        JOIN openers ON left_over GLOB opener
      ),
      own AS (
        SELECT item_id, place, at, named_item_id, note_kind
        FROM notes
        WHERE opening NOT GLOB '*[a-z0-9_]'
          AND (
            (opening GLOB 'closed[^a-z0-9_]*' AND opening NOT GLOB '*[.#]*' AND opening NOT GLOB '*[^a-z0-9_]not[^a-z0-9_]*')
            OR (item_id, place, at, '') IN (SELECT item_id, place, at, left_over FROM opened)
          )
      )
      SELECT item_id, named_item_id, note_kind
      FROM (SELECT *, row_number() OVER (PARTITION BY item_id ORDER BY place, at) AS nth FROM own)
      WHERE nth = 1
    `,
});
