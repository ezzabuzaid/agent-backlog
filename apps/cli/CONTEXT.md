# Agent Backlog: terms

These are the words of this tool. The CLI, the code, the tests and the docs use
these words with these meanings. Use no other word for the same thing.

## Items

**Item**: one unit of work in the backlog. An item belongs to one repository.

**Item ID**: the number of an item. The tool never gives the ID of a deleted
item to a new item.

**Repository**: a Git repository that the tool knows. The tool identifies it by
its Git common directory. A checkout that moves or is cloned again has a new
one; `repos relink` points the repository at it and keeps its ID and items.

**Kind**: what an item is: `feature`, `defect`, `risk` or `debt`.

**Work type**: how the work came in: `business`, `internal`, `change` or
`unplanned`.

**Open** and **done**: the two statuses of an item. An item is done when it has
a completion time.

**Complete**: to mark an item done (`items complete`). **Reopen**: to mark a
done item open again (`items reopen`).

**Completed into**: a done item is completed into another item when its work
ended there. The tool keeps this as a link with a kind, from the item to the
other one (ADR 0006). A done item has at most one such link, and a reopen
deletes it. The tool refuses a link that makes a cycle.

**Duplicate**: the kind of a link between two items that were filed for the same
problem or the same change.

**Merged**: the kind of a link from an item that was a different request, whose
work the other item took over.

**File**: to put a new item in the backlog (`items create`).

**Filed text**: the title and the description that an item was filed with. The
tool keeps them, with the repository that the item was filed in, and an update
of the item does not change them (ADR 0005). An item with no filed text was
filed before the tool kept it: its filed text is not recorded.

**Delete**: to destroy an item with its conditions, its filed text and its link
to another item (`items delete`). Its session events stay. No later item gets
its ID. The tool refuses to delete an item that another item waits on or was
completed into.

## Readiness

These terms describe the design of #4203.

**Condition**: a fact that must be true before work on an item can start. An
item has zero or more conditions.

**Condition ID**: the number of a condition. Two conditions never have the same
ID, also when they are of different kinds.

**Remove**: to take a condition out of its item by its ID
(`conditions remove`). The item stays. Remove is not delete: delete destroys an
item, remove takes out a condition.

**Removed condition**: a condition that was removed by its ID. It no longer
holds its item back. The tool keeps it as it was, with its check, note or
answer, in a tombstone (ADR 0003). No later condition gets its ID.

**Resolve**: to mark an until condition met with a note, or to answer a
decision (`conditions resolve <condition> --message`). A resolved condition is
met. The tool resolves the other kinds by its own checks.

**Met**: a condition is met when its fact is true.

**Ready**: an open item is ready when all its conditions are met. An open item
with no conditions is ready.

**Waiting**: an open item is waiting when one or more of its conditions are not
met.

**Unknown**: the tool could not check a condition, for example because npm or
Git did not answer. An unknown condition is never met. An item with an unknown
condition is not ready.

Each condition has one kind:

**Blocked by**: another item must be done. The tool checks this in the
database. The tool refuses a blocked-by condition that makes a cycle.

**Published**: npm must have a version of a package that satisfies a version
range. The tool checks this with `npm view`, and keeps the result with the time
of the check.

**Clean**: a repository must have no uncommitted files at a path pattern. The
tool checks this with `git status --porcelain`. Use it when another session
holds those files.

**Until**: an event or a judgement that the tool cannot check, for example "a
third copy appears" or "the test fails on CI". A person or an agent marks it
met, with a note. The option that adds it is `--event`.

**Decision**: a question for the user. It is met when the user answers. The
tool keeps the answer in the user's own words. An item waits on one decision at
a time: the tool refuses a second question while the first has no answer.

## Words to avoid

| Avoid                    | Use                                              |
| ------------------------ | ------------------------------------------------ |
| trigger                  | condition (or until, for an event)               |
| dependency               | blocked by                                       |
| blocker                  | condition that is not met                        |
| gate                     | condition                                        |
| unblocked                | ready                                            |
| pending                  | waiting (for an item), not met (for a condition) |
| remove (an item)         | delete                                           |
| delete (a condition)     | remove                                           |
| close, done (as a verb)  | complete                                         |
| decide, meet (as a verb) | resolve                                          |
