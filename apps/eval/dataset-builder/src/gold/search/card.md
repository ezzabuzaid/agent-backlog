# agent-backlog-search

The searches that Claude Code agents ran on a backlog of software tickets, and the tickets they searched. Use it to compare search tools on questions that agents really asked.

## What is in it

- **corpus**: each ticket of the backlog as it was on the day of the release, with its title and its text.
- **search**: keyword searches (`agent-backlog items list -q`). More than half are one word, such as "reaper".
- **similar**: searches by meaning (`--similar`), usually about ten words and rarely a single one.

Each search has its time, its release, its side and its group. The group is the Claude Code session that ran it. All searches of one session are on one side.

Two more fields say where a search came from, so that you can filter or weigh by them:

- **project**: the folder that the session ran in, such as "zukhruf", which has nearly half of the searches.
- **automated**: true when no person was in the session (`claude -p` or the Agent SDK). Few searches are.

Both are empty when the fact is not known.

## Sides

Use `dev` to tune a search tool, as often as you want. Use `test` once, to confirm a choice.

## What it does not have

- **No answers.** The ticket that an agent opened after a search is weak proof that it was the right one, so the dataset ships no qrels. A judge grades what your tools find.
- **No need.** The text is what the agent typed. What it was looking for is not written down, so a one-word search can be hard to judge.

## Limits

- **One backlog.** The tickets are one person's, about 55 code repositories, nearly all in English.
- **Tickets change.** Their text is that of the release day, so a ticket can say more than it did when the search ran.
- **No search that could be read is left out.** Some are not real questions, such as a bare ticket number, and some texts repeat. Choose in your evaluation which searches count.
- **Some searches could not be read.** The words of a search that come from a file, another command or a variable that its command line does not set are not known, so the search is not here.
- **The sides are not fully apart.** Different sessions can use the same words, so some searches in `test` are close to one in `dev`. `release.lock.json` counts them, as `near-duplicates-on-two-sides`.
