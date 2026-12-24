# agent-backlog-duplicates

Pairs of software tickets that were recorded as the same work, or as taken over by the earlier one. Use it to test whether a search tool finds the ticket that already exists when someone files a new one.

## What is in it

There are two subsets, by what the note on the closed ticket says:

- **duplicate**: the two tickets are the same work ("duplicate of", "same as"). Use this one to test a search tool.
- **merged-later**: the earlier ticket took over the later one ("folded into", "merged into", "superseded by", "covered by"). That can be a decision made after both were filed, which no search could find from their texts.

Each subset has the same three parts:

- **corpus**: each ticket of the backlog as it was on the day of the release, with its title and its text. Both subsets share it.
- **queries**: the title of a ticket that was filed later.
- **qrels**: the earlier ticket of the pair, with grade 1. A query can have more than one.

Pairs that share a ticket are one group, and a group is on one side, in both subsets.

## Where the answers come from

An agent or the owner closed one ticket of each pair with a note such as "duplicate of #682". The dataset takes the pair and its subset from that note. It counts only a note about the ticket itself, not "not the same as #1520". An agent read the pairs of 2026-12-22, when the rule for the notes was made; later pairs come from the rule alone. No person graded the pairs.

The note names the other ticket and often repeats its title. So each line of the answer's text, and each part of its title, that names the ticket that asks is cut, with everything on that line. A search tool sees the ticket without it. A pair whose question names its own answer is left out.

## Sides

Use `dev` to tune a search tool, as often as you want. Use `test` once, to confirm a choice.

## Limits

- **It is small.** Look at the number of queries before you trust a small difference between two tools.
- **More tickets can be right.** Only the pairs that someone noticed are here. A ticket with no qrel is not judged, not wrong.
- **The ticket that asks is in the corpus too**, under the id of its query. Leave it out of the results before you score.
