# 3. Roles are assigned once per group by an elt rule, and splits are SQL selections

Status: accepted, 2026-12-18 (Ezz ruled on the paper, #8990).

Amended on 2026-12-21 (Ezz): a query's release is the first release whose build saw it, not the first cut-off on or after its first-seen time. A release takes the queries in bronze up to its cut-off that no earlier release holds, so a query that reaches bronze late joins the next open release and a closed release never changes. Bronze arrival time cannot carry this: a reset or a re-read sets every row's commit again. See docs/dataset-framework.md, ruling of 2026-12-21.

## Context

48 of 91 search test pairs of the published dataset share a session with a dev pair (fa8776b, probed 2026-12-18). Leaders split by the group that carries shared knowledge: CodeSearchNet by repository, SWE-bench and SWE-Gym by disjoint repositories, sklearn `GroupShuffleSplit`. Ezz ruled (2026-12-18) that the role is hashed by group. A hash needs code (SQLite has no sha256); relating rows is SQL (the per-row/relating rule of the framework doc).

## Decision

The project declares a silver table of `(query_id, group_key)`. `GroupRoles` is an elt `UniformRule` that writes `role = sha256(salt + ":" + group_key)[0] < devShare × 256 ? "dev" : "test"` once per query; its fingerprint is its salt and share, so the role never moves unless they change. A query's release is SQL: the first declared cut-off on or after its first-seen time. Each `Split` is a `View` over role and release, with a `minimum` checked before writing. `devShare` is one value for every release: the hash decides each query alone, so a new release feeds dev and test alike, and `fresh` is the test role of the newest release.

## Consequences

Adding queries never moves an old one. Releases are declared in code (TFDS `VERSION`, dbt seeds), so git shows when each closed.
