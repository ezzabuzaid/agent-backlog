# agent-backlog-duplicates

Pairs of software tickets that were recorded as the same work, or as taken over by the earlier one. Use it to test whether a search tool finds the ticket that already exists when someone files a new one.

## What is in it

There are two subsets, by how the closed ticket ended:

- **duplicate**: the two tickets are the same work ("duplicate of", "same as"). Use this one to test a search tool.
- **merged-later**: the earlier ticket took over the later one ("folded into", "merged into", "superseded by", "covered by"). That can be a decision made after both were filed, which no search could find from their texts.

Each subset has the same three parts:

- **corpus**: each ticket of the backlog as it was on the day of the release, with its title and its text. Both subsets share it.
- **queries**: the title of a ticket that was filed later.
- **qrels**: the earlier ticket of the pair, with grade 1. A query can have more than one.

Two more columns are for a judge, such as a language model, that is asked whether two tickets are the same work. Each ticket of the corpus has them, and each query of `duplicate`. The queries of `merged-later` do not.

- **filed**: the repository, the title and the text of the ticket, as it was filed. It holds less when that is not proven.
- **proven**: true when the title and the text in `filed` are proven to be all that the ticket was filed with.

Pairs that share a ticket are one group, and a group is on one side, in both subsets.

## Where the answers come from

An agent or the owner closed one ticket of each pair and named the other. Since 2026-12-25 the command that closes a ticket can record the other ticket, and whether the two are the same work or the other one took over the work. The dataset takes the pair and its subset from that record. For a ticket with no record it reads the note on the ticket, such as "duplicate of #682". A note counts only on a ticket that is closed, and not when the other ticket's record says how the two are related. It counts only a note about the ticket itself, not "not the same as #1520". An agent read the pairs of 2026-12-22, when the rule for the notes was made; nobody read the later pairs. No person graded the pairs.

A note names the other ticket and often repeats its title. So each line of the answer's text, and each part of its title, that names the ticket that asks is cut, with everything on that line. A search tool sees the ticket without it. A pair whose question names its own answer is left out.

## Where the filed texts come from

A ticket is often changed after it is filed, and a later note can give the answer away. So give a judge `filed`, not `text`.

Since 2026-12-25 the backlog records the title, the text and the repository of a ticket when it is filed. An older ticket is proven when it was never changed after it was filed, or when the command that filed it holds the whole text. The repository of an older ticket can be one that it moved to later.

When a query is not proven, `filed` has its repository and its title alone. When a ticket of the corpus is not proven, `filed` has the opening of the text, if the command that filed the ticket shows it. If not, it has the `title` and the `text` of the row, up to the first later note. A later note is known by its form: a line that opens with a date or with a word such as "closed" or "done", a line that ends another ticket, such as "merged from #12", or a status word with a date after it, such as "CLOSED 2026-11-13". A note that ends another ticket is cut from the title too.

These are the counts of the build of 2026-12-27:

|                                 | All    | Proven | Not proven |
| ------------------------------- | ------ | ------ | ---------- |
| tickets in the corpus           | 10,692 | 6,739  | 3,953      |
| queries of `duplicate`, on dev  | 28     | 16     | 12         |
| queries of `duplicate`, on test | 22     | 11     | 11         |

| Pairs of `duplicate` | All | Proven on both sides | On one side | On neither |
| -------------------- | --- | -------------------- | ----------- | ---------- |
| dev                  | 29  | 8                    | 9           | 12         |
| test                 | 23  | 9                    | 5           | 9          |

Report a score for all pairs, and one for the pairs that are proven on both sides.

Of the 3,953 tickets that are not proven, 544 have a known opening. Of the other 3,409, 2,765 are cut at a later note, 1,305 have a title and no text, and one has its repository alone. 24% of the characters of these 3,409 texts stay.

## Sides

Use `dev` to tune a search tool, as often as you want. Use `test` once, to confirm a choice.

## Limits

- **It is small.** Look at the number of queries before you trust a small difference between two tools.
- **More tickets can be right.** Only the pairs that someone noticed are here. A ticket with no qrel is not judged, not wrong.
- **The ticket that asks is in the corpus too**, under the id of its query. Leave it out of the results before you score.
- **No person confirmed the filed texts or the answers.**
- **A text that is not proven can hold words that were written after the filing.** 208 of the 3,409 texts with no known opening still have a date after the day of the filing, a few of them planned dates. Six of these tickets are in pairs of `duplicate`: 2394 and 4921 ask, with their title alone, and 1954, 2179, 6886 and 6945 answer. A later change with no date cannot be found.
- **The cut also takes text that was filed**, since a filed line can open with a date too. An agent read 40 cut texts of an earlier build, and 10 had clearly lost some.
- **Three texts end in the heading of a note that was cut**: those of 1949, 7143 and 7789.
- **Two proven tickets name their own answer** in the text that they were filed with: 8293 in `duplicate`, and 6197 in `merged-later`. A pair is left out only when the title names the answer.
