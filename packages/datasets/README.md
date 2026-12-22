# @agent-backlog/datasets

> **Built except `DatasetBuilder`.** Ezz accepted the API on paper on 2026-12-18 (#8990). `Release`, `GroupRoles`, `Split`, `Subset` and `ReleaseLock` are built and exported; `DatasetBuilder` is not built yet (#9393), so its signature, `build` and the errors `ReleaseRefused`, `UnknownRelease` and `ReleaseClosed` are still on paper.

> **Changed on 2026-12-22, not in the API below yet.** Ezz ruled that `build` creates the release by itself, named by its date: a project declares no `Release` and no cut-off, the upload freezes a draft, and `build` takes no release name. So `releases`, `cutOff`, `UnknownRelease` and `ReleaseClosed` below go when `DatasetBuilder` is built (#9393; [docs/dataset-framework.md](../../docs/dataset-framework.md), rulings of 2026-12-22).

Builds a versioned evaluation dataset from raw sources in three layers, and writes each release as a Hugging Face dataset folder with a lock file. The layers are bronze (the source as it was copied), silver (facts of the domain) and gold (one consumer's shape). [elt](https://github.com/ezzabuzaid/elt) runs the copies and the derived tables; `@zukhruf/evals` writes the Hugging Face layout and card. This package adds what turns tables into a dataset release: releases, roles, splits, subsets, the gates and the lock file.

The words in these documents have one meaning each. See the glossary in [GLOSSARY.md](./GLOSSARY.md).

The standing guide is [docs/dataset-framework.md](../../docs/dataset-framework.md). The package lives here until littlebit publishes (#9370).

## Declare a dataset

A project declares one `DatasetBuilder` for each dataset it publishes. Every part is built with `new` where you can see it.

```ts
import { SQLiteDestination } from '@eltjs/elt-sqlite';

import {
  DatasetBuilder,
  GroupRoles,
  Release,
  Split,
  Subset,
} from '@agent-backlog/datasets';

const warehouse = new SQLiteDestination({ path: 'output/warehouse.sqlite' });

export const search = new DatasetBuilder({
  name: 'agent-backlog-search',
  warehouse,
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
      queries: searchQueries, // no qrels: the evaluation judges this dataset
      splits: [
        new Split({ name: 'dev', role: 'dev' }),
        new Split({ name: 'test', role: 'test', releases: 'closed' }),
        new Split({ name: 'fresh', role: 'test', releases: 'newest' }),
      ],
    }),
  ],
  checks, // views of failing rows, severity warn | error (shape not on paper yet, #9393)
  card: { prose: 'search-card.md' }, // the only hand-written part
  output: 'output/agent-backlog-search',
});

export const duplicates = new DatasetBuilder({
  name: 'agent-backlog-duplicates',
  // the same warehouse; its own releases, roles, checks, card and output
  subsets: [
    new Subset({
      name: 'duplicate',
      corpus,
      queries: duplicateQueries,
      qrels: duplicateQrels, // this dataset ships its answers
      splits: [
        new Split({ name: 'dev', role: 'dev' }),
        new Split({ name: 'test', role: 'test' }),
      ],
    }),
  ],
});
```

The project runs its elt `Pipeline` once, which copies the sources and refreshes the derived tables, and then calls `build` on each builder.

The example declares `warehouse` with no bronze copies. [Build the bronze layer of a dataset](./docs/recipes/build-the-bronze-layer-of-a-dataset.md) gives them.

## Build a release

```ts
const lock = await search.build({ release: '2026-12', clock });
// → output/agent-backlog-search/  (HF parquet layout, README.md card, release.lock.json)
```

`build` refuses to write the folder when a blocking check fails, and the lock file lists every check result.

## Prove a build is deterministic

```ts
const again = await search.build({ release: '2026-12', clock });
assert.deepEqual(again.digest, lock.digest);
```

Two builds of one release read bronze as of the same point with the same rule fingerprints, so their locks are equal.

## What happens underneath

| Call                       | Underneath                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `new DatasetBuilder(…)`    | validates names only: the releases that each subset's splits name exist, and every subset name is unique. No I/O.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `build({ release })`       | The project has run its pipeline. 1. reads each closed release at its pinned commit and checks the files against the sha256 in its lock ([ADR 0007](./docs/adr/0007-a-closed-release-is-its-published-copy-and-the-next-build-reads-its-roles-from-there.md)). 2. reads the warehouse as of one point (elt as-of reading). 3. gives the open release the queries up to its cut-off that no closed release holds, so a late query joins it. 4. takes the role and group of a released query from its release, and computes a role with `GroupRoles` only for a group with no released query. Its tables carry the name of the dataset, so two builders share one warehouse. 5. runs every check: reads its `View` of failing rows; a blocking error stops here with `ReleaseRefused`. 6. writes each subset and split through `HfDatasetLayout`, the card through `DatasetCard` plus `card.md`. 7. writes `release.lock.json`. |
| `new ReleaseLock(content)` | copies and freezes the content, and sets `digest` to the sha256 of its canonical JSON (keys sorted at every depth), so two equal contents give one digest whatever their key order.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `lock.write(path)`         | writes `toJSON()` (the content and its digest) as 2-space JSON plus a newline.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `ReleaseLock.read(path)`   | parses the file, validates every field, hashes the content's canonical JSON again and throws `InvalidReleaseLock` when it differs from the stored digest.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

## Errors

| Error                | When                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ReleaseRefused`     | a blocking check failed. Read `failures` (each check's failing rows are the rows of its view) and fix the data or the rule.                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `UnknownRelease`     | `build({ release })` names no declared release. Declare it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `ReleaseClosed`      | the release's cut-off is past and its lock exists with another digest. A closed release never changes: declare a new release.                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `InvalidReleaseLock` | `ReleaseLock.read` finds a file that is not JSON, lacks a field, or whose content does not hash to its stored digest. The lock is damaged: build the open release again, or take a closed release's lock from git.                                                                                                                                                                                                                                                                                                                                                                       |
| `InvalidDeclaration` | a declaration makes no sense: a `Release` with an empty name or an invalid cut-off; a `GroupRoles` whose `devShare` is not strictly between 0 and 1; a `Split` with an empty name or one that is not a Hugging Face split name (letters, digits and `_`, joined by `.`), a role other than `dev` or `test`, or a release list that is empty or names one twice; a `Subset` with an empty name or one that is not a Hugging Face config name (letters, digits, `-` and `_`), with no split, or with two splits of one name. Fix the declaration; it is thrown by `new`, before any build. |

## What the package does not do

- **It does not copy, derive tables, read as of a point, partition, keep lineage or redact.** elt does these ([ADR 0002](./docs/adr/0002-a-dataset-builder-composes-an-elt-pipeline-and-owns-no-sql-engine.md)).
- **It does not write the Hugging Face layout or card.** `@zukhruf/evals` does (card metadata fields: zukhruf #9389).
- **It does not upload.** The `hf` CLI does, as an Nx target.
- **It does not schedule, and has no UI, Python runtime or distributed runner.** It never will.

## Who uses it

| Consumer                                                              | How                                       | Record |
| --------------------------------------------------------------------- | ----------------------------------------- | ------ |
| agent-backlog `apps/eval/dataset-builder` (first)                     | everything above                          | #8990  |
| agent-plugin memory-curator eval (later, after the move to littlebit) | `DatasetBuilder`, `GroupRoles`, `Release` | #9370  |

## The same concepts in other systems

| Here             | Hugging Face `datasets`    | TFDS                        | Dagster / dbt                                                       |
| ---------------- | -------------------------- | --------------------------- | ------------------------------------------------------------------- |
| `DatasetBuilder` | `DatasetBuilder`           | `DatasetBuilder`            | `Definitions` / dbt project                                         |
| `build`          | `download_and_prepare`     | `tfds build`                | materialize / `dbt build`                                           |
| `Release`        | `Version`                  | `VERSION` + `RELEASE_NOTES` | —                                                                   |
| `ReleaseLock`    | `download_checksums`       | `checksums.tsv`             | DVC `dvc.lock`                                                      |
| `Subset`         | `BuilderConfig`            | `BuilderConfig`             | —                                                                   |
| `Split`          | `Split`, `ReadInstruction` | split dict                  | —                                                                   |
| `GroupRoles`     | —                          | —                           | sklearn `GroupShuffleSplit(groups)`, ML.NET `samplingKeyColumnName` |
| `DatasetCheck`   | `VerificationMode`         | —                           | `AssetCheckSpec` + severity + `blocking` / dbt test `severity`      |

## Why no npm package does this

Searched on 2026-12-18 (`registry.npmjs.org/-/v1/search`): `keywords:stdlib dataset`, `medallion architecture`, `dataset pipeline bronze silver gold`, `software-defined assets typescript`, `data asset graph typescript`, `huggingface dataset builder`, `eval dataset pipeline`, `data contracts checks typescript`. No hit builds versioned datasets from sources; `@huggingface/hub` uploads files, which the `hf` CLI already does. Node has no such module (built-in exports searched for dataset, medallion, lineage, asset, pipeline: only `stream.pipeline` and `node:sea` assets).

## API

```ts
export class DatasetBuilder {
  constructor(options: {
    name: string;
    warehouse: SQLiteDestination; // every layer, read as of one point; the project's pipeline has filled it
    releases: readonly Release[];
    roles: GroupRoles;
    subsets: readonly Subset[];
    checks: readonly DatasetCheck[]; // this package's own type; its shape is not on paper yet (#9393)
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
  });
}

export class Subset {
  constructor(options: {
    name: string;
    corpus: View;
    queries: View;
    qrels?: View; // absent when the dataset ships no answers
    splits: readonly Split[]; // one or more, each name once
  });
}

export class ReleaseLock {
  readonly release: string;
  readonly asOf: string; // the bronze as-of point
  readonly rules: Readonly<Record<string, string>>; // table → rule fingerprint
  readonly tables: Readonly<Record<string, { rows: number; sha256: string }>>;
  readonly splits: Readonly<Record<string, Readonly<Record<string, number>>>>; // subset → split → queries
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
    splits: Record<string, Record<string, number>>;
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

## Documentation

**Concepts**

- [How a query gets its release](./docs/concepts/how-a-query-gets-its-release.md)

**Recipes**

- [Build the bronze layer of a dataset](./docs/recipes/build-the-bronze-layer-of-a-dataset.md)

**Decisions**

- [ADR 0001](./docs/adr/0001-the-package-is-named-datasets-and-its-classes-follow-hugging-face-tfds-dagster-and-dbt.md): the package is named datasets, and its classes follow Hugging Face, TFDS, Dagster and dbt.
- [ADR 0002](./docs/adr/0002-a-dataset-builder-composes-an-elt-pipeline-and-owns-no-sql-engine.md): a dataset builder composes an elt pipeline and owns no SQL engine (superseded in part by ADR 0008: a builder takes no pipeline).
- [ADR 0003](./docs/adr/0003-roles-are-assigned-once-per-group-by-an-elt-rule-and-splits-are-sql-selections.md): roles are assigned once per group by an elt rule, and splits are SQL selections (superseded in part by ADR 0006, ADR 0007 and ADR 0008).
- [ADR 0004](./docs/adr/0004-a-build-reads-bronze-as-of-the-release-point-and-writes-a-release-lock.md): a build reads bronze as of the release point and writes a release lock (superseded in part by ADR 0007 and ADR 0008).
- [ADR 0005](./docs/adr/0005-rules-tag-rows-and-a-blocking-check-stops-the-build-before-it-writes.md): rules tag rows, and a blocking check stops the build before it writes (superseded in part on 2026-12-22: the checks run in `build`, and the list of blocking checks changed).
- [ADR 0006](./docs/adr/0006-a-query-joins-the-first-release-whose-build-saw-it.md): a query joins the first release whose build saw it.
- [ADR 0007](./docs/adr/0007-a-closed-release-is-its-published-copy-and-the-next-build-reads-its-roles-from-there.md): a closed release is its published copy, and the next build reads its roles from there.
- [ADR 0008](./docs/adr/0008-a-builder-describes-one-dataset-and-each-subset-holds-its-own-splits.md): a builder describes one dataset, and each subset holds its own splits.
