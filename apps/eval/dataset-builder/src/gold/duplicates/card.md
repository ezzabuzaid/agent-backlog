# agent-backlog-duplicates

Pairs of software tickets where the earlier one is about the same work, or already covers it. Use it to test whether a search tool finds the ticket that already exists when someone files a new one.

## What is in it

- **corpus**: each ticket of the backlog as it was on the day of the release, with its title and its text.
- **queries**: the title of a ticket that was filed later.
- **qrels**: the earlier ticket that is about the same work or covers it. A query can have more than one.

Pairs that share a ticket are one group, and a group is on one side.

## Where the answers come from

An agent or the owner closed one ticket of each pair with a note such as "duplicate of #682". The dataset takes the pair from that note. It counts only a note about the ticket itself, not "not the same as #1520". Every pair of the first release was read by hand.

The note names the other ticket and often repeats its title. So each line of the answer's text, and each part of its title, that names the ticket that asks is cut, with everything on that line. A search tool sees the ticket without it. A pair whose question names its own answer is left out.

## Sides

Use `dev` to tune a search tool, as often as you want. Use `test` once, to confirm a choice.

## Limits

- **It is small.** Look at the number of queries before you trust a small difference between two tools.
- **More tickets can be right.** Only the pairs that someone noticed are here. A ticket with no qrel is not judged, not wrong.
- **The ticket that asks is in the corpus too**, under the id of its query. Leave it out of the results before you score.
