# @agent-backlog/datasets

> **Built except `DatasetBuilder`.** Ezz accepted the API on paper on 2026-12-18 (#8990). `Release`, `GroupRoles`, `Split`, `Subset` and `ReleaseLock` are built and exported; `DatasetBuilder` waits on elt #9250 (#9393), so its signature, `build` and the errors `ReleaseRefused`, `UnknownRelease` and `ReleaseClosed` are still on paper.

Builds a versioned evaluation dataset from raw sources in three layers, and writes each release as a Hugging Face dataset folder with a lock file. The layers are bronze (the source as it was copied), silver (facts of the domain) and gold (one consumer's shape). [elt](https://github.com/ezzabuzaid/elt) runs the copies and the derived tables; `@zukhruf/evals` writes the Hugging Face layout and card. This package adds what turns tables into a dataset release: releases, roles, splits, subsets, the gates and the lock file.

The standing guide is [docs/dataset-framework.md](../../docs/dataset-framework.md). The package lives here until littlebit publishes (#9370).

## Tasks

### Declare a dataset

A project declares one `DatasetBuilder`. Every part is built with `new` where you can see it.

```ts
import { Pipeline } from '@eltjs/elt';
import { SQLiteDestination } from '@eltjs/elt-sqlite';

import {
  DatasetBuilder,
  GroupRoles,
  Release,
  Split,
  Subset,
} from '@agent-backlog/datasets';

const bronze = new SQLiteDestination({ path: 'output/bronze.sqlite' });
const warehouse = new SQLiteDestination({ path: 'output/warehouse.sqlite' });

export const builder = new DatasetBuilder({
  name: 'agent-backlog-search',
  bronze,
  warehouse,
  pipeline: new Pipeline({ connections, history, derived, clock, admission }),
  releases: [
    new Release({
      name: '2026-12',
      cutOff: new Date('2026-12-31T23:59:59.999Z'),
    }),
  ],
  roles: new GroupRoles({
    salt: 'agent-backlog-search',
    devShare: 0.5,
    groups: queryGroups, // a silver table: (query_id, group_key)
  }),
  subsets: [
    new Subset({
      name: 'search',
      corpus,
      queries: searchQueries,
      qrels: searchQrels,
    }),
    new Subset({
      name: 'similar',
      corpus,
      queries: similarQueries,
      qrels: similarQrels,
    }),
  ],
  splits: [
    new Split({ name: 'dev', role: 'dev', minimum: 60 }),
    new Split({ name: 'test', role: 'test', releases: 'closed', minimum: 60 }),
    new Split({ name: 'fresh', role: 'test', releases: 'newest', minimum: 60 }),
  ],
  checks, // elt DatasetChecks (#9250), severity warn | error
  card: { prose: 'card.md' }, // the only hand-written part
  output: 'output/agent-backlog-search',
});
```

### Build a release

```ts
const lock = await builder.build({ release: '2026-12', clock });
// → output/agent-backlog-search/  (HF parquet layout, README.md card, release.lock.json)
```

`build` refuses to write the folder when a blocking check fails, and the lock file lists every check result.

### Prove a build is deterministic

```ts
const again = await builder.build({ release: '2026-12', clock });
assert.deepEqual(again.digest, lock.digest);
```

Two builds of one release read bronze as of the same point with the same rule fingerprints, so their locks are equal.

## Signatures

```ts
export class DatasetBuilder {
  constructor(options: {
    name: string;
    bronze: SQLiteDestination; // read as of the release's point
    warehouse: SQLiteDestination; // silver and gold; rebuildable
    pipeline: Pipeline; // the project's elt copies and derived tables
    releases: readonly Release[];
    roles: GroupRoles;
    subsets: readonly Subset[];
    splits: readonly Split[];
    checks: readonly DatasetCheck[]; // elt #9250
    card: { prose: string }; // path of card.md
    output: string; // the folder `publish` uploads
  });
  build(options: {
    release: string;
    clock: Clock;
    signal?: AbortSignal;
  }): Promise<ReleaseLock>;
}

export class Release {
  constructor(options: { name: string; cutOff: Date });
  readonly name: string;
  readonly cutOff: Date; // a query belongs to the first release whose build saw it; a late query joins the next open release
}

export class GroupRoles extends UniformRule {
  // an elt rule: one row in, one row out
  constructor(options: {
    salt: string;
    devShare: number;
    groups: View | SQLiteTable;
  });
  // role = sha256(salt + ':' + group_key)[0] < devShare * 256 ? 'dev' : 'test'
}
export type Role = 'dev' | 'test';

export class Split {
  constructor(options: {
    name: string;
    role: Role;
    releases?: 'all' | 'closed' | 'newest' | readonly string[]; // default 'all'
    minimum: number; // from the power calculation
  });
}

export class Subset {
  constructor(options: {
    name: string;
    corpus: View;
    queries: View;
    qrels: View;
  });
}

export class ReleaseLock {
  readonly release: string;
  readonly asOf: string; // the bronze as-of point
  readonly rules: Readonly<Record<string, string>>; // table → rule fingerprint
  readonly tables: Readonly<Record<string, { rows: number; sha256: string }>>;
  readonly splits: Readonly<
    Record<string, { queries: number; minimum: number }>
  >;
  readonly funnel: Readonly<Record<string, Readonly<Record<string, number>>>>; // table → reason → rows not kept
  readonly checks: readonly {
    name: string;
    severity: 'warn' | 'error';
    failing: number;
  }[];
  readonly digest: string; // sha256 of all of the above
  constructor(content: {
    release: string;
    asOf: string;
    rules: Record<string, string>;
    tables: Record<string, { rows: number; sha256: string }>;
    splits: Record<string, { queries: number; minimum: number }>;
    funnel: Record<string, Record<string, number>>;
    checks: readonly {
      name: string;
      severity: 'warn' | 'error';
      failing: number;
    }[];
  }); // computes the digest from the content
  write(path: string): Promise<void>;
  toJSON(): object; // the content's fields and digest, what write stores
  static read(path: string): Promise<ReleaseLock>;
}
```

## What happens underneath

| Call                       | Underneath                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `new DatasetBuilder(…)`    | validates names only: every split's releases exist, every subset name is unique. No I/O.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `build({ release })`       | 1. runs `pipeline` once (bronze copies new rows; derived tables refresh). 2. reads bronze as of the release's point (elt as-of reading). 3. writes `silver_query_releases` (SQL: the queries in bronze up to the cut-off that no earlier release holds, so a late query joins this release) and `gold_query_roles` (`GroupRoles`). 4. materializes each split as a `View` over role and release. 5. runs every `DatasetCheck`; a blocking error stops here with `ReleaseRefused`. 6. writes each subset and split through `HfDatasetLayout`, the card through `DatasetCard` plus `card.md`. 7. writes `release.lock.json`. |
| `new ReleaseLock(content)` | copies and freezes the content, and sets `digest` to the sha256 of its canonical JSON (keys sorted at every depth), so two equal contents give one digest whatever their key order.                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `lock.write(path)`         | writes `toJSON()` (the content and its digest) as 2-space JSON plus a newline.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `ReleaseLock.read(path)`   | parses the file, validates every field, hashes the content's canonical JSON again and throws `InvalidReleaseLock` when it differs from the stored digest.                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

## Errors

| Class                | When                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | What the caller does                                                                      |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `ReleaseRefused`     | a blocking check failed, or a split is below its minimum                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | read `failures` (each check's failing rows are in its table) and fix the data or the rule |
| `UnknownRelease`     | `build({ release })` names no declared release                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | declare it                                                                                |
| `ReleaseClosed`      | the release's cut-off is past and its lock exists with another digest                                                                                                                                                                                                                                                                                                                                                                                                                                                     | a closed release never changes: declare a new release                                     |
| `InvalidReleaseLock` | `ReleaseLock.read` finds a file that is not JSON, lacks a field, or whose content does not hash to its stored digest                                                                                                                                                                                                                                                                                                                                                                                                      | the lock is damaged: build the release again                                              |
| `InvalidDeclaration` | a declaration makes no sense: a `Release` with an empty name or an invalid cut-off; a `GroupRoles` whose `devShare` is not strictly between 0 and 1; a `Split` with an empty name or one that is not a Hugging Face split name (letters, digits and `_`, joined by `.`), a role other than `dev` or `test`, a minimum that is not a positive whole number, or a release list that is empty or names one twice; a `Subset` with an empty name or one that is not a Hugging Face config name (letters, digits, `-` and `_`) | fix the declaration; it is thrown by `new`, before any build                              |

## The same concepts in other systems

| Here                 | Hugging Face `datasets`    | TFDS                        | Dagster / dbt                                                       |
| -------------------- | -------------------------- | --------------------------- | ------------------------------------------------------------------- |
| `DatasetBuilder`     | `DatasetBuilder`           | `DatasetBuilder`            | `Definitions` / dbt project                                         |
| `build`              | `download_and_prepare`     | `tfds build`                | materialize / `dbt build`                                           |
| `Release`            | `Version`                  | `VERSION` + `RELEASE_NOTES` | —                                                                   |
| `ReleaseLock`        | `download_checksums`       | `checksums.tsv`             | DVC `dvc.lock`                                                      |
| `Subset`             | `BuilderConfig`            | `BuilderConfig`             | —                                                                   |
| `Split`              | `Split`, `ReadInstruction` | split dict                  | —                                                                   |
| `GroupRoles`         | —                          | —                           | sklearn `GroupShuffleSplit(groups)`, ML.NET `samplingKeyColumnName` |
| `DatasetCheck` (elt) | `VerificationMode`         | —                           | `AssetCheckSpec` + severity + `blocking` / dbt test `severity`      |

## Why no npm package does this

Searched on 2026-12-18 (`registry.npmjs.org/-/v1/search`): `keywords:stdlib dataset`, `medallion architecture`, `dataset pipeline bronze silver gold`, `software-defined assets typescript`, `data asset graph typescript`, `huggingface dataset builder`, `eval dataset pipeline`, `data contracts checks typescript`. No hit builds versioned datasets from sources; `@huggingface/hub` uploads files, which the `hf` CLI already does. Node has no such module (built-in exports searched for dataset, medallion, lineage, asset, pipeline: only `stream.pipeline` and `node:sea` assets).

## Not in this package

- Copies, derived tables, as-of reads, checks, partitions, lineage, redaction: elt.
- The Hugging Face layout and card: `@zukhruf/evals` (card metadata fields: zukhruf #9389).
- Uploading: the `hf` CLI, as an Nx target.
- Scheduling, a UI, Python runtimes, distributed runners: never.

## Who uses what

| Consumer                                                              | Uses                                      |
| --------------------------------------------------------------------- | ----------------------------------------- |
| agent-backlog `apps/eval/dataset` (first)                             | everything above                          |
| agent-plugin memory-curator eval (later, after the move to littlebit) | `DatasetBuilder`, `GroupRoles`, `Release` |
