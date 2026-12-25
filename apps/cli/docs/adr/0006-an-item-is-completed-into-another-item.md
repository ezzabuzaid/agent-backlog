# 6. An item is completed into another item

Status: accepted, 2026-12-25. Tracked in #9808.

## Context

Some items end in another item. An item can be a duplicate: it was filed for
the same problem or the same change as the other item. Or it can be merged: it
was a different request, and the other item took over its work.

The backlog kept this fact only as a sentence that an agent writes in the
description, such as "duplicate of #682". A reader had to guess the other item
and the reason from the words, and the guess was wrong before (#9636).

## Decision

The table `completed_into` has one row for each item that was completed into
another item: the item, the `kind` (`duplicate` or `merged`), the other item and
the time of the record. The link points from the item that ended to the item that
stays.

The link is a property of the completion. It is written when an item is
completed, or later while the item is done, and it goes when the item is
reopened or deleted. So the database refuses a link on an open item:
`item_status` is always `done`, and the foreign key on the item and this status
finds a done item only. ADR 0002 ties a condition to its kind in the same way.
The same key refuses to reopen an item that has a link, so the store deletes the
link first, in the same transaction.

The database also refuses a link without a kind or another item, a link of an
item to itself, a link to an item that does not exist, a second link of one
item, and the delete of an item that others were completed into. It cannot see a
cycle, as a cycle has more than one row. The store reads the links before it
writes one, and refuses a cycle of any length, as it does for blocked-by
conditions.

An item can be completed into an item that was itself completed into a third one.
The store keeps each link as it was given and does not rewrite it.

A session that completes an item records the event `done`, with a link or without
one. A new or changed link on a done item records `update` and keeps the
completion time. The same link again changes nothing and records nothing.

The foreign keys are `ON DELETE RESTRICT`, and a trigger deletes the link before
its item is deleted, for the reason in ADR 0005: `DROP TABLE` runs no trigger, so
the database refuses to drop `backlog_items` while a link is left.

Schema 11 has this design. The upgrade from schema 10 adds the table, two indexes
and the trigger, and changes no row.

## Consequences

- A link says that the caller who completed the item gave it. It does not prove
  that the caller was right: the wrong item or the wrong kind is still possible.
- An answer carries the link of an item as `completedInto`, with the title of the
  other item. An item with no link has no such field. The CLI prints the field
  for every item with `--json`: `null` when the item has no link.
- A link changes neither the version nor the update time of an item, as a
  condition does not. A reader of the links reads the table.
- A replaced link leaves no copy of the old one. Only the output of the command
  that replaced it names the old link.
- To complete a done item again without naming another item keeps the link that
  it has. Only a reopen removes the link of an item that stays, and the item then
  loses its completion time too.
- A later upgrade that makes `backlog_items` again fails when it does not carry
  `completed_into`.

## Alternatives that we did not choose

- **A sixth kind of condition.** A condition is a fact that must be true before
  work on an item can start. A duplicate says that no work will start. As a
  condition it would take part in readiness, and it would stay after a reopen.
- **A third status beside open and done.** The status could then stand without the
  other item, and each reader of "done" would have to know it.
- **An event of the session.** A write outside a session records no event, an event
  is never corrected, and nothing ties it to the present state of the item.
- **Two columns on `backlog_items`.** One could be filled without the other, and
  almost every row would hold two empty values.
- **Two tables, one for each kind.** Both kinds need the same rules: one other item,
  not itself, no cycle, only on a done item. With two tables an item could be in
  both, and a cycle could pass through both without being seen.
- **Turn the old sentences into links.** A link that the tool read from a sentence
  would look the same as one that a caller gave, but it is a guess. The dataset
  of duplicates keeps its rule for the old sentences.
- **`ON DELETE CASCADE` on the item.** An upgrade that makes `backlog_items` again
  and forgets `completed_into` could then delete links without an error.
