# 2. A condition has one ID across kinds

Status: accepted, 2026-12-16. Item IDs are tracked in #322.

## Context

ADR 0001 gives each condition kind its own table. Each table gave its own IDs,
so the IDs of two kinds started at 1 and were the same. On a schema-7 file, a
blocked-by condition, a published condition and an until condition could all be
condition #1. `show --json` then showed the same ID for different conditions,
and a command that takes a condition ID had to know the kind first. `met` reads
only until conditions, so it could not tell "no condition #1" from "condition
#1 is not an until condition".

Item IDs had a similar problem. SQLite gives the greatest ID again when the item
with that ID is removed (`INTEGER PRIMARY KEY` without `AUTOINCREMENT`). A
tombstone, a session event or an ID that an agent wrote down could then name a
new item. The schema had two triggers that removed the old tombstone and the old
events when an ID came back.

## Decision

A condition has one ID in one table, `conditions`. The table holds what each
condition has: its ID, its item, its kind and the time it was added.

The five kind tables of ADR 0001 stay. Each kind table keeps its own typed
fields and its own unique key, so a condition of one kind still cannot hold the
fields of another kind. A row of a kind table has the same ID as its row in
`conditions`.

Each kind table keeps `item_id`, because its unique key needs it (an item is
blocked by another item once). Each kind table also has a `kind` column that is
a generated constant, for example `'until'` in `until_conditions`. The foreign
key of a kind row is `(id, item_id, kind)` and refers to
`conditions (id, item_id, kind)`. So:

- A kind row cannot name another item than its condition.
- A kind row cannot belong to a condition of another kind.
- When a condition goes, its kind row and its check, note or answer go too
  (`ON DELETE CASCADE`).

The checks, the notes and the answers still refer to the kind table, not to
`conditions`. So a check can only belong to a published or a clean condition.

`backlog_items` and `conditions` use `AUTOINCREMENT`. The tool never gives the
ID of a removed item or a removed condition again. The two triggers that removed
the old tombstone and the old events of a reused ID are removed, because no ID
comes back.

Schema 8 has this design. The upgrade from schema 7:

1. Gives every condition a new ID in one sequence, in the order of
   `created_at_ms`. When two conditions have the same time, the order of the
   kind tables decides (blocked by, published, clean, until, decision), then
   the old ID. The new IDs start above the greatest old ID of any kind.
2. Copies every table that refers to `backlog_items` to temporary tables.
3. Drops these tables from the children up, then `backlog_items`. With foreign
   keys on, `DROP TABLE` first deletes every row. This would delete the
   children by `ON DELETE CASCADE`, or fail on `ON DELETE RESTRICT`. The upgrade
   cannot turn foreign keys off inside its transaction.
4. Makes the tables again from the parents down, and copies the rows back with
   the new condition IDs.
5. Starts the item ID sequence above the greatest item ID, the greatest
   tombstone ID and the greatest session event ID. The greatest item can be a
   removed one, and only its tombstone or its events keep its ID.

## Consequences

- `show --json` gives a different ID to each condition. A command can find a
  condition by its ID alone, without its kind.
- The condition IDs of an existing file change one time, in the upgrade to
  schema 8. An ID that an agent wrote down before the upgrade names no
  condition after it, because the new IDs start above every old ID: a command
  that takes it fails with "not found" and does not change another condition.
- An item ID and a condition ID each name one thing for all time.
- The database cannot stop a `conditions` row that has no kind row. SQLite has
  no foreign key that refers to one of five tables. The store writes the two
  rows in one transaction.
- `ready_marks` and the session events hold item IDs, not condition IDs. The
  upgrade copies them as they are.

## Alternatives that we did not choose

- **One table for all conditions, with a column for each field.** ADR 0001
  refuses this: the database then cannot stop a condition that holds the
  fields of another kind.
- **Show the kind with the ID, for example `until:1`.** Each command and each
  caller must then carry two values for one condition.
- **One shared sequence without a parent table.** SQLite has no sequence object.
  A parent table is the SQLite way to share one sequence of IDs.
- **A foreign key on the ID only.** A kind row could then belong to a condition
  of another kind, or name another item.
