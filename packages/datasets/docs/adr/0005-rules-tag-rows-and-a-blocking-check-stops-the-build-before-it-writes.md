# 5. Rules tag rows, and a blocking check stops the build before it writes

Status: accepted, 2026-12-18 (Ezz ruled on the paper, #8990).

## Context

The old builders deleted rows (the shown rule dropped 1,028 picks from the published files) and kept no reason. datatrove (`filter_reason`), Dolma (attributes), Data-Juicer (stats, then filter), NeMo (identify, then remove) and SWE-rebench (`meta`) tag first and select later. dbt, Dagster, Soda and Pandera give a check a severity and keep its failing rows.

## Decision

A silver or gold rule writes `kept` and `reason` columns and never filters; gold views select `kept` rows; the lock's funnel counts the rest by reason. Checks are elt `DatasetCheck`s (#9250) with `severity: 'warn' | 'error'` and `blocking`; `build` runs them after the tables and before the folder, and a failed blocking error throws `ReleaseRefused` with each check's failing rows in its table. The first release's blocking checks: no query in two roles, the answer existed at query time, each split at or above its minimum, the judge-agreement bound, and a secret scan of the folder.

## Consequences

Every filter can be measured and undone by a rule version. The first publish waits for elt #9250 (already ruled, 2026-12-18).
