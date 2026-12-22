# agent-backlog-search

The searches that Claude Code agents ran on a backlog of software tickets, and the tickets they searched. Use it to compare search tools on questions that agents really asked.

## What is in it

- **corpus**: each ticket of the backlog as it was on the day of the release, with its title and its text.
- **search**: keyword searches (`agent-backlog items list -q`). Many are one word, such as "reaper".
- **similar**: searches by meaning (`--similar`), most of them a sentence.

Each search has its time, its release, its side and its group. The group is the Claude Code session that ran it. All searches of one session are on one side.

## Sides

Use `dev` to tune a search tool, as often as you want. Use `test` once, to confirm a choice.

## What it does not have

- **No answers.** The ticket that an agent opened after a search is weak proof that it was the right one, so the dataset ships no qrels. A judge grades what your tools find.
- **No need.** The text is what the agent typed. What it was looking for is not written down, so a one-word search can be hard to judge.
- **Noise.** Some searches are tries of the command itself.

## Limits

One person's backlog, in English, about software. The tickets are the text of the release day, so a ticket can say more than it did when the search ran.
