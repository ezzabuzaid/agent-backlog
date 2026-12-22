# How a query gets its release

A **release** is a named set of queries closed at a cut-off ([GLOSSARY.md](../../GLOSSARY.md)). Each query belongs to exactly one release. A query's release is **the first release whose build saw it**: a release takes the queries in bronze up to its cut-off that no earlier release holds. So a query that reaches bronze late joins the next open release, and a closed release never gains or loses a query. [ADR 0006](../adr/0006-a-query-joins-the-first-release-whose-build-saw-it.md) records the decision.

`DatasetBuilder` and its `build` are still on paper ([README](../../README.md)), so this page tells the rule that `build` follows when it is built. The `Release` class is built: it holds the name and the cut-off ([src/release.ts](../../src/release.ts)).

> **Changed on 2026-12-22 (Ezz).** A project declares no release and no cut-off. `build` makes a draft named by its date, the upload freezes it, and the next build takes the queries that no frozen release holds. The rule of this page stays: a late query joins the next release. Read "cut-off" below as the time of the build that was uploaded.

## An example: a session that arrives late

Two releases are declared:

```ts
new Release({ name: '2026-12', cutOff: new Date('2026-12-31T23:59:59.999Z') });
new Release({ name: '2027-01', cutOff: new Date('2027-01-31T23:59:59.999Z') });
```

The steps in time:

1. On 2026-12-30 an agent on devbox runs a search. Syncthing does not yet share that session with the Mac, so bronze does not have it.
2. Release `2026-12` is built and published. Its build reads bronze up to the cut-off, and the devbox query is not there. `2026-12` is now closed.
3. On 2027-01-03 Syncthing brings the devbox session to the Mac, and the next copy puts it into bronze.
4. Release `2027-01` is built. It takes the queries in bronze up to its cut-off that no earlier release holds. The devbox query is in bronze, and `2026-12` does not hold it, so it goes into `2027-01`.

| Query                           | Search ran | In bronze  | Release   |
| ------------------------------- | ---------- | ---------- | --------- |
| A search of 2026-12-20, on time | 2026-12-20 | 2026-12-20 | `2026-12` |
| The devbox search, late         | 2026-12-30 | 2027-01-03 | `2027-01` |
| A search of 2027-01-10, on time | 2027-01-10 | 2027-01-10 | `2027-01` |

The published `2026-12` stays as it was. A reader who measured on it gets the same queries next month.

## Why not the time of the search

The search time is the event time: the time the agent ran the search. With the event time, the late devbox query would belong to `2026-12`, because it ran before that cut-off. But `2026-12` is closed and published. The query would then change a closed release, or the build would need a guard that finds such queries. With the rule of this page, bronze needs no freshness or reconciliation checks, so #9457, which asked for them, is closed (ruling of 2026-12-21, [docs/dataset-framework.md](../../../../docs/dataset-framework.md)).

## Why not the time the query reached bronze

Bronze has a time for each row: the commit that wrote it (`committed_in`). That time could place a query too, but it is not stable. A reset of bronze, or a re-read after a new reader version, sets every row's `committed_in` again. On 2026-12-21, 19,894 of 19,943 sessions in bronze showed the reset of 2026-12-19. With this time, a reset would move old queries into the newest release.

The rule uses neither time. It uses the releases themselves: a query that an earlier release holds stays there. Only a query that no release holds yet goes into the next open release.

## The cost

A late query sits in a release that is dated after its search. In the example, a search of 2026-12-30 is in `2027-01`. A reader who groups the queries by the month of the search sees a few queries one release late. The rule accepts this cost, because a closed release that changes costs more: each result measured on it would no longer be reproducible.

## Evidence

- `docs/dataset-framework.md`, line 43 (the ruling of 2026-12-21): a query's release is the first release whose build saw it; bronze arrival time is not the record, because 19,894 of 19,943 sessions show the reset of 2026-12-19; #9457 is closed.
- `docs/adr/0003-roles-are-assigned-once-per-group-by-an-elt-rule-and-splits-are-sql-selections.md`, its Decision: states the old rule, "the first declared cut-off on or after its first-seen time"; its status line says it is superseded in part by [ADR 0006](../adr/0006-a-query-joins-the-first-release-whose-build-saw-it.md), which records this rule as the decision of 2026-12-21.
- `README.md`, the `build({ release })` row of "What happens underneath": step 3 gives the open release the queries up to its cut-off that no closed release holds.
- `src/release.ts`: `Release` holds `name` and `cutOff`; `src/release.test.ts` checks that a release keeps both, and that an empty name or an invalid cut-off throws `InvalidDeclaration`.
- Commits `2466d42` and `762a7b4`: the docs and both ADRs take this rule (Ezz, 2026-12-21).
