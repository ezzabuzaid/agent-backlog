import { View } from '@eltjs/elt-sqlite';

import {
  backlogItems,
  filedItems,
  repositories,
} from '../bronze/agent-backlog.ts';
import { toolCalls } from '../bronze/coding-agent-sessions.ts';
import { destination } from '../destination.ts';

export default new View({
  into: destination,
  name: 'silver_filed_tickets',
  description:
    'Each backlog item with the title and text it was filed with, as far as bronze can prove them, one row for an item. The backlog records both since schema 10 of its store (2026-12-25). Of an item filed before, it keeps only the newest title and description, so source says how the filed ones are known, and an item with no proof is here too, as unproven.',
  columns: {
    item_id: 'The backlog item, as bronze backlog_items names it.',
    title:
      'The title the item was filed with; its title of today when source is unproven.',
    text: 'The text the item was filed with: all of it when proven is 1; its opening lines, perhaps not all of it, when source is command-opening; the description of today, with all that was written into it later, when source is unproven.',
    source:
      'What proves the title and the text. recorded: the backlog wrote both down when the item was filed. The other sources are for an item with no such record. unchanged: the item was never written again after it was filed. command: the last agent-backlog command before the item existed that holds its title gives this text, from its first character to its last, as the description. command-opening: that command holds this text in one piece, but goes on after it, or passes it in a way that does not show where the description ends, such as a variable, a function or a file. unproven: bronze shows none of these.',
    proven:
      '1 when source proves all of the title and the text (recorded, unchanged or command), else 0.',
    repository:
      'The name of the repository the item was filed in when source is recorded or unchanged; else the one it is in today, since bronze does not show whether it was moved.',
  },
  // The command that filed an item is the last one that holds its title before
  // the item exists. Only the ten-minute slot of the filing and the one before
  // are read, since to search every command for every title takes too long.
  // Only an item that neither recorded nor unchanged proves needs its command.
  // A shell escapes " ` $ and \ in a double-quoted text, so those are undone.
  // An escaped " is char(1) in typed, so that it cannot pass for the quote that
  // closes the description.
  // A closing quote proves the end only right after the flag: a script can add
  // a note to a text that it keeps in a variable.
  // min(rank) and max(at_ms) also pick the row that the bare columns beside
  // them come from (sqlite.org/lang_select.html#bareagg).
  sql: `
      WITH RECURSIVE commands AS MATERIALIZED (
        SELECT
          at_ms,
          at_ms / 600000 AS slot,
          typed
        FROM (
          SELECT
            CAST(unixepoch(timestamp, 'subsec') * 1000 AS INTEGER) AS at_ms,
            replace(replace(replace(replace(json_extract(arguments, '$.command'), '\\"', char(1)), '\\\`', '\`'), '\\$', '$'), '\\\\', '\\') AS typed
          FROM "${toolCalls.name}"
          WHERE tool = 'Bash' AND instr(arguments, 'agent-backlog') > 0
        )
      ),
      filings AS MATERIALIZED (
        SELECT item.id AS item_id, max(command.at_ms), command.typed, replace(command.typed, char(1), '"') AS command
        FROM "${backlogItems.name}" AS item
        JOIN (VALUES (0), (1)) AS earlier
        JOIN commands AS command
          ON command.slot = item.created_at_ms / 600000 - earlier.column1
          AND command.at_ms <= item.created_at_ms
          AND instr(replace(command.typed, char(1), '"'), item.title) > 0
        WHERE item.updated_at_ms <> item.created_at_ms
          AND item.id NOT IN (SELECT item_id FROM "${filedItems.name}")
        GROUP BY item.id
      ),
      lines(item_id, line, rest, ends_at) AS (
        SELECT id, '', description || char(10), 0
        FROM "${backlogItems.name}"
        WHERE id IN (SELECT item_id FROM filings)
        UNION ALL
        SELECT
          lines.item_id,
          substr(rest, 1, instr(rest, char(10)) - 1),
          substr(rest, instr(rest, char(10)) + 1),
          ends_at + instr(rest, char(10))
        FROM lines
        JOIN filings ON filings.item_id = lines.item_id
        JOIN "${backlogItems.name}" AS item ON item.id = lines.item_id
        WHERE rest <> ''
          AND instr(filings.command, substr(item.description, 1, ends_at + instr(rest, char(10)) - 1)) > 0
      ),
      openings AS MATERIALIZED (
        SELECT item.id AS item_id, item.title, substr(item.description, 1, max(lines.ends_at) - 1) AS text, item.repository_id
        FROM lines
        JOIN "${backlogItems.name}" AS item ON item.id = lines.item_id
        WHERE trim(lines.line) <> ''
        GROUP BY item.id
      ),
      flags(flag) AS (
        VALUES ('--description '), ('--description='), (' -d ')
      ),
      quotes(opens, closes, quote_inside) AS (
        VALUES
          ('"', '"', char(1)),
          ('''', '''', '"'),
          ('"$(cat <<''EOF''' || char(10), char(10) || 'EOF' || char(10) || ')"', '"')
      ),
      argument_ends(after) AS (
        VALUES (' '), (char(10)), (')'), (';')
      ),
      known(item_id, title, text, repository_id, source, rank) AS (
        SELECT item_id, title, description, repository_id, 'recorded', 0
        FROM "${filedItems.name}"
        UNION ALL
        SELECT id, title, description, repository_id, 'unchanged', 1
        FROM "${backlogItems.name}"
        WHERE updated_at_ms = created_at_ms
        UNION ALL
        SELECT item_id, title, text, repository_id, 'command', 2
        FROM openings
        JOIN filings USING (item_id)
        JOIN flags
        JOIN quotes
        JOIN argument_ends
        WHERE instr(typed || char(10), flag || opens || replace(text, '"', quote_inside) || closes || after) > 0
        UNION ALL
        SELECT item_id, title, text, repository_id, 'command-opening', 3
        FROM openings
        UNION ALL
        SELECT id, title, description, repository_id, 'unproven', 4
        FROM "${backlogItems.name}"
      ),
      surest AS (
        SELECT item_id, title, text, repository_id, source, min(rank)
        FROM known
        GROUP BY item_id
      )
      SELECT
        surest.item_id,
        surest.title,
        surest.text,
        surest.source,
        surest.source IN ('recorded', 'unchanged', 'command') AS proven,
        repository.name AS repository
      FROM surest
      JOIN "${repositories.name}" AS repository ON repository.id = surest.repository_id
    `,
});
