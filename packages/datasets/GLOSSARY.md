# Glossary

> **Accepted on paper, 2026-12-18** (#8990). Words of `@agent-backlog/datasets`, and the word other systems use for each.

| Term         | Meaning                                                                                                                                                      | Elsewhere                                               |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------- |
| Dataset      | the published artifact: one Hugging Face repo with its subsets, splits and card. In elt, "dataset" means one table; this package calls a table an **asset**. | HF dataset, TFDS dataset                                |
| Asset        | one table in the warehouse, declared with what it is made from (an elt `View` or `ComputedDataset`)                                                          | Dagster asset, dbt model                                |
| Bronze       | the source's rows as they were copied; never deleted; `bronze.sqlite`                                                                                        | Databricks bronze, Kedro raw                            |
| Silver       | facts of the domain, true for any consumer; `silver_*` tables in `warehouse.sqlite`                                                                          | Databricks silver, dbt intermediate                     |
| Gold         | one consumer's exact shape; `gold_*` tables, written out as the HF layout                                                                                    | Databricks gold, dbt mart                               |
| Release      | a named set of queries closed at a cut-off; a closed release never gains or loses a query                                                                    | TFDS version, TREC DL query set per year                |
| As-of point  | the bronze position a release reads, so a rebuild sees the same rows                                                                                         | Iceberg/Delta/Dolt `AS OF`                              |
| Release lock | `release.lock.json`: as-of point, rule fingerprints, table hashes, split sizes, funnel, check results                                                        | DVC `dvc.lock`, TFDS `checksums.tsv`                    |
| Role         | a query's stored label: `dev` (tune freely) or `test` (confirm once)                                                                                         | train/test assignment                                   |
| Group        | the queries linked by the same session, the same normalized text, or a near-duplicate cluster; they share one role                                           | sklearn `GroupShuffleSplit` groups, CodeSearchNet repos |
| Split        | a named selection over role and release with a minimum size                                                                                                  | HF split, ir_datasets filtered queries                  |
| Subset       | one kind of query with its corpus and qrels (`search`, `similar`, `duplicate`)                                                                               | HF/TFDS `BuilderConfig`                                 |
| Funnel       | for each table, how many rows each rule did not keep, and why                                                                                                | SWE-bench stage counts, datatrove stats                 |
| Check        | a query of failing rows with a severity (`warn` or `error`) and whether it blocks; elt `DatasetCheck` (#9250)                                                | Dagster asset check, dbt data test                      |
| Card         | the published README: YAML that `build` generates, plus the prose of `card.md`                                                                               | HF dataset card, MTEB TaskMetadata                      |
