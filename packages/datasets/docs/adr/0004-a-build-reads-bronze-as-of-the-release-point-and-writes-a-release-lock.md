# 4. A build reads bronze as of the release point and writes a release lock

Status: accepted, 2026-12-18 (Ezz ruled on the paper, #8990).

## Context

Bronze grows on every copy, so "the same inputs" needs a fixed point. DVC writes `dvc.lock` (inputs, params, output hashes), Dagster tags each materialization with its provenance, datatrove writes per-step stats, TFDS writes `checksums.tsv`.

## Decision

`build({ release })` reads bronze as of that release's point and writes `release.lock.json` into the output folder: the as-of point, every rule fingerprint, each gold table's row count and sha256, each split's size and minimum, the funnel (rows not kept, by reason) and every check result, plus a digest of all of it. A release whose lock exists with another digest is refused (`ReleaseClosed`).

## Consequences

Determinism is checked by comparing two digests. The card's counts and funnel come from the lock, so the card never disagrees with the data.
