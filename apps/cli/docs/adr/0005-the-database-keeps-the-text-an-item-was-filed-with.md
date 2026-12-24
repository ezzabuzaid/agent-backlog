# 5. The database keeps the text an item was filed with

Status: accepted, 2026-12-25. Tracked in #9808.

## Context

The backlog keeps only the newest title, description and repository of an item.
Agents edit a description as they work: they add notes, a diagnosis, and the
sentence that says where the work went. So the first text is lost at the first
edit. The backlog cannot give it back: a session event records that an update
happened, not what it changed. A recorded command can, for some items: the
transcript of the session that filed the item.

The dataset of duplicates needs the first text. Its question is "would a search
at the time of filing find the earlier item?", and a text that already names
the earlier item answers itself. About 150 items are filed each day.

## Decision

The table `filed_items` has one row for each item, with the `title`, the
`description` and the `repository_id` that the item was filed with. It holds the
repository because `items update --repository` moves an item.

A trigger on `backlog_items` writes the row in the transaction of the insert. No
command inserts it, so no code path can file an item without it. A second
trigger refuses an `UPDATE` that changes `item_id`, `title` or `description`.
The database does not refuse every way to rewrite a filed text: a person who
writes SQL on the file can use `INSERT OR REPLACE`, or a `DELETE` and then an
`INSERT`. No code of the store does this.

`repository_id` names the real repository that the item was filed in. When a
checkout is cloned again, one real repository can have two rows in
`repositories`, and `repos relink` merges them: it keeps one row and deletes the
other. The relink first gives the filed rows of the deleted repository the ID of
the kept one. The ID changes, but the repository that it names does not. So the
trigger lets `repository_id` change. The foreign key is `ON DELETE RESTRICT`, so
the database refuses any other delete of a repository that a filed row names.

The relink cannot see that the two rows are one real repository. When all items
of a project were moved away and another project then took its folder, a relink
of the other project onto that folder names it as the repository in which the
items of the first project were filed.

The filed text goes with its item: a third trigger deletes the row before
`items delete` deletes the item. When the delete is refused, the row stays. The
foreign key on `item_id` is `ON DELETE RESTRICT`. `DROP TABLE` deletes the rows by
the rules of the foreign keys and runs no trigger, so the database refuses to
drop `backlog_items` while a filed row is left.

An item that was filed before schema 10 has no row. No row means "not recorded".

Schema 10 has this design. The upgrade from schema 9 adds the table and the three
triggers, and changes no row.

## Consequences

- Each command takes the same input and gives the same output as before. No
  command shows the filed text: a reader takes it from the database file.
- A secret that someone files in an item and then edits out stays in
  `filed_items` until the item is deleted.
- A later upgrade that makes `backlog_items` again fails when it does not carry
  `filed_items`. It must make the first trigger only after the items are back. If
  not, the trigger records the text of that day as the filed text of an item
  that has no row.
- A later log of each change (#8484) can start from the filed text.

## Alternatives that we did not choose

- **The title and the description in the `add` event.** `item_events` gets a row
  only when a Claude Code session writes, so an item that a person files has
  none. The other nine actions would have empty columns. The table has no key,
  so the dataset builder copies all of it, with every text, at each build.
- **A log of each change with its old and new values (#8484).** It can hold up
  to nine times the text (about 91 against 10 million characters in 28 days,
  both upper bounds), and nothing that needs the first text needs the rest.
  #8484 waits for its own reasons.
- **Fill the table for the items that exist.** The store does not have their
  first text. An edit outside a session leaves no event, so "never edited" is a
  guess too. A recorded command has the first text of some items, but it comes
  from outside the store, and the row would look the same as one that the
  database recorded. A reader that needs these texts takes them from the
  commands.
- **No foreign key on `repository_id`.** The ID of a deleted repository can come
  back for another repository, because `repositories` has no `AUTOINCREMENT`. The
  filed row would then name the wrong one.
- **`ON DELETE CASCADE` on `item_id`.** An upgrade that makes `backlog_items` again
  and forgets `filed_items` would then delete every filed text without an error.
- **Delete the filed row with its repository.** The relink of a cloned folder
  would then destroy the filed text of an item that still exists.
