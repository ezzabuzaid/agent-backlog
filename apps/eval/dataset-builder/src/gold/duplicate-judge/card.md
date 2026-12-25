# agent-backlog-duplicate-judge

Pairs of texts from software tickets whose right answer is known without a reader. Use it to check a judge, such as a language model, that is asked whether two tickets are duplicates. It is not made to test a search tool.

## What is in it

There are two subsets:

- **built**: pairs that are cut out of one ticket. 34 have the answer 1 and 28 the answer 0 on each side.
- **recorded**: pairs of tickets that were recorded as the same work when one of them was closed. The answer is 1.

Each subset has the same three parts:

- **queries**: the text that is about to be filed, one for each pair.
- **corpus**: the texts that exist. Both subsets share it.
- **qrels**: the answer of each pair, with grade 1 or 0. A grade 0 is an answer, not a missing one.

Each text opens with the line `Repository: <name>`, on both sides of a pair. The title of a ticket is the next paragraph of the text, and the column `title` is empty.

## How the built pairs are made

| Part, at the end of the query's id | The query             | The text that exists | Answer | Pairs on each side |
| ---------------------------------- | --------------------- | -------------------- | ------ | ------------------ |
| `title-own-text`                   | the title of a ticket | its own text         | 1      | 20                 |
| `step-in-whole`                    | one step of a ticket  | the whole ticket     | 1      | 14                 |
| `whole-in-step`                    | the whole ticket      | another of its steps | 0      | 14                 |
| `two-steps`                        | one step of a ticket  | another of its steps | 0      | 14                 |

The answer is 1 when the text that exists asks for all of the query, and 0 when it asks for a part of it or for something else.

A step is a part of a numbered list below a label of work, such as "Fix:" or "Steps:". The label is a whole line or sentence that ends with a colon, so a list below "Out of scope:" gives no step. A step has 40 to 600 characters and is at most half of the text. The two steps of a ticket share less than 30% of their words, and each holds less than half of the words of the title. The last step of a list is never used, since nothing shows where it ends. A title has 30 characters and 5 words or more, and half or more of its words stand in the text, which has 200 characters or more. A word here has 4 characters or more. The text of the ticket has 8,000 characters or less, and the ticket is in no known pair of duplicates.

The built pairs are drawn from tickets filed up to 2026-12-24, the last of them ticket 10415. The order of a hash of the ticket's id picks up to 20 tickets of each side for a title, and up to 20 for steps. Both sides get the same number, so the side with fewer tickets decides: 14 tickets with steps are left on `test`, and `dev` takes 14 too.

A ticket is left out when one of its two steps, or its title, is that of an earlier ticket on either side, word for word but for the case of the letters A to Z. So the older ticket stays, and no copy of it is on the other side.

Four tickets are left out by name, since a reader of `dev` found that an answer 0 may not hold:

- 4509 and 8256: one step is most of the work of the ticket.
- 8292: the step of `whole-in-step` reports the same problem as the whole ticket.
- 3907: the two steps can be read as one change.

The file `release.lock.json` counts the pairs that are left out, by reason.

## Where the texts come from

Each text is the one that the ticket was filed with. Since 2026-12-25 the backlog records the title, the text and the repository of a ticket when it is filed. The text of an older ticket is used only when it is proven: the ticket was never changed after it was filed, or the command that filed it holds the whole text. An older ticket with only a part of its text proven, or none, is not used. The repository of an older ticket is the one of today: a ticket that was moved after it was filed shows the repository that it moved to.

The recorded pairs are those of the subset `duplicate` of `agent-backlog-duplicates` whose two tickets have such a text. An agent or the owner recorded each one when a ticket was closed, with the command that closes it or with a note such as "duplicate of #682".

## Sides

Use `dev` to tune a judge, as often as you want. Use `test` once, to confirm a choice. A group is on one side: the pairs of one ticket, or the recorded pairs that share a ticket. The sides follow the same rule as in `agent-backlog-duplicates`, so a ticket that both hold is on the same side in both.

## Limits

- **No person labelled anything here.** An agent or the owner recorded the same-work pairs when a ticket was closed. The built pairs hold by the way they are made. One Claude model, which knew the answer that each pair should have, read the 62 pairs of `dev` of this draw on 2026-12-25: the steps in full, and the openings of the longer texts. It found that 62 of 62 hold, with the four tickets above left out. The draw can still change: when an old ticket is edited, or when a drawn ticket is recorded as the same work as another one, or as taken over by it, since another ticket then takes its place. The new pairs are read before an upload. Nobody read the pairs of `test`, so pairs as doubtful as those of the four tickets can be there.
- **It can prove a judge wrong, not right.** The built pairs are easy, since both sides come from one ticket. They show a judge that copies words or misreads "a part of".
- **The built pairs are fewer cases than pairs.** The 42 pairs with a step on a side come from 14 tickets.
- **`recorded` is too small for a pass mark.** Report it beside the result. It says little about how many real duplicates a judge misses. Some of its pairs may not be decidable from the filed texts alone.
