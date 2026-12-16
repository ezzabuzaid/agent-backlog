# 3. A condition is removed by its ID

Status: accepted, 2026-12-16. Tracked in #8815.

## Context

The tool could add a condition and mark it met, but it could not remove one
(#6539, #6261, #8023, #8253, #8707, #8736). A blocked-by condition on the wrong
item, an until condition with a wrong event or a question that is no longer
asked held its item back while the item stayed.

ADR 0002 gives each condition one ID across the kinds, and the tool never gives
that ID again. So one ID is enough to find the condition to remove.

## Decision

The backlog removes a condition by its ID, of any kind
(`BacklogConditions.remove`). In one transaction, the store:

1. Reads the condition with its check, met note or answer. When no condition
   has the ID, it refuses with `ConditionNotFoundError`, which names no kind.
2. Writes a tombstone of the condition in `condition_tombstones`.
3. Deletes the row of the condition from `conditions`. Its kind row and its
   check, note or answer go too (`ON DELETE CASCADE`, ADR 0002).
4. Records the session event `remove-condition` on the item of the condition.

The removal answers the condition as it was, with the time of the removal.

A tombstone has these columns:

- `condition_id`, the primary key. No later condition gets the ID (ADR 0002),
  so one ID names one tombstone.
- `item_id`, with no foreign key: a tombstone stays when its item is removed,
  as a session event does.
- `kind`, `created_at_ms` and `removed_at_ms`.
- `content`, a JSON object with the fields of the kind, and the check, the met
  note or the answer, as the removal answered them.

The removal of an item does not write condition tombstones. The item has its
own tombstone, and its conditions go with it.

Schema 9 has this design. The upgrade from schema 8 adds
`condition_tombstones`. It also makes `item_events` again, because SQLite cannot
change the `CHECK` of a column, and the `CHECK` of `action` must accept
`remove-condition`. No foreign key, view or trigger refers to `item_events`, so
the upgrade copies the table to a temporary table, drops it, makes it again
with its index, and copies the rows back with their `rowid`. The session events
of a session stay in their order.

## Consequences

- An item whose only unmet condition is removed is ready. When an earlier
  `ready` saw the item waiting, the next `ready` shows it as new.
- A blocked-by condition that is removed no longer counts in the cycle check.
  So the reverse blocked-by condition can be added after it.
- A command that removes a condition can show what it removed, also a met note
  or an answer that cannot be written again in the same words.
- No operation reads the tombstones yet. They keep the facts for a later read
  or for a person who reads the file.

## Alternatives that we did not choose

- **Mark the condition as removed and keep its rows.** Each read of a condition
  must then skip the removed ones, and the cycle check and `openDecisions` must
  skip them too. A missed skip holds an item back.
- **A trigger that writes the tombstone.** The delete of an item and the delete
  of a duplicate condition row in `add` also delete `conditions` rows. A trigger
  would write tombstones for them too.
- **One tombstone column for each field of each kind.** Most columns would be
  empty in each row. The kind tables keep the typed fields of a live condition
  (ADR 0001); a tombstone only keeps a record.
