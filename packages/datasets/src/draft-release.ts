import type { SQLiteReading, View } from '@eltjs/elt-sqlite';

import type { DraftCorpus } from './draft-corpus.ts';
import {
  type AnswerRow,
  type GroupRow,
  type LeftOutRow,
  readAnswers,
  readDocuments,
  readGroups,
  readQueries,
} from './gold-rows.ts';
import type { GroupRoles, Role } from './group-roles.ts';
import type { PublishedQuery } from './published-query.ts';
import { releaseFilter } from './split-releases.ts';
import type { Split } from './split.ts';
import type { Subset } from './subset.ts';
import { readRules } from './warehouse-rules.ts';

type Assignment = { readonly group: string; readonly role: Role };

type DraftQuery = {
  readonly id: string;
  readonly text: string;
  readonly at: string;
  readonly release: string;
  // One for each row of the groups table, so the checks see none and several.
  readonly groups: readonly Assignment[];
};

type QueryById = readonly [id: string, query: PublishedQuery];

export type DraftSubset = {
  readonly name: string;
  readonly corpus: DraftCorpus;
  readonly queries: {
    readonly table: string;
    readonly kept: readonly DraftQuery[];
    readonly leftOut: readonly LeftOutRow[];
  };
  readonly answers:
    { readonly table: string; readonly rows: readonly AnswerRow[] } | undefined;
  readonly splits: readonly {
    readonly name: string;
    readonly queries: readonly QueryById[];
  }[];
};

export type DraftRelease = {
  readonly name: string;
  readonly asOf: string;
  readonly rules: Readonly<Record<string, string>>;
  readonly funnel: Readonly<Record<string, Readonly<Record<string, number>>>>;
  readonly groups: {
    readonly table: string;
    readonly rows: readonly GroupRow[];
  };
  readonly subsets: readonly DraftSubset[];
};

async function assignRoles(
  roles: GroupRoles,
  rows: readonly GroupRow[],
): Promise<ReadonlyMap<string, readonly Assignment[]>> {
  const assignments = new Map<string, Assignment[]>();
  for (const [group, members] of Map.groupBy(rows, (row) => row.group_key)) {
    const [result] = await roles.compute([group]);
    if (result === undefined || !('value' in result))
      throw new Error(`GroupRoles gives the group ${group} no role.`);
    const { role } = result.value;
    for (const { query_id } of members)
      assignments.getOrInsertComputed(query_id, () => []).push({ group, role });
  }
  return assignments;
}

function countReasons(rows: readonly LeftOutRow[]): Record<string, number> {
  return Object.fromEntries(
    [...Map.groupBy(rows, ({ reason }) => reason)]
      .map(([reason, { length }]) => [reason, length] as const)
      .sort(([one], [other]) => (one < other ? -1 : 1)),
  );
}

function takeQueries(
  split: Split,
  kept: readonly DraftQuery[],
  draft: string,
): QueryById[] {
  const takes = releaseFilter(split, draft);
  return kept
    .filter(({ release }) => takes(release))
    .flatMap(({ id, text, at, release, groups }) =>
      groups
        .filter(({ role }) => role === split.role)
        .map(
          ({ group, role }) =>
            [id, { text, at, release, role, group }] as const,
        ),
    );
}

export async function assembleRelease(
  { sql, position, at }: SQLiteReading,
  {
    roles,
    subsets,
  }: { readonly roles: GroupRoles; readonly subsets: readonly Subset[] },
): Promise<DraftRelease> {
  const name = at.toZonedDateTimeISO('UTC').toPlainDate().toString();
  const groups = readGroups(sql, roles.groups);
  const assignments = await assignRoles(roles, groups);
  const corpora = new Map<View, DraftCorpus>();
  const drafts = subsets.map((subset): DraftSubset => {
    const rows = readQueries(sql, subset.queries);
    const kept = rows
      .filter((row) => row.kept === 1)
      .map(({ _id, text, at }) => ({
        id: _id,
        text,
        at,
        release: name,
        groups: assignments.get(_id) ?? [],
      }));
    return {
      name: subset.name,
      corpus: corpora.getOrInsertComputed(subset.corpus, (view) => ({
        table: view.name,
        path:
          corpora.size === 0
            ? 'corpus.parquet'
            : `corpus/${subset.name}.parquet`,
        documents: readDocuments(sql, view),
      })),
      queries: {
        table: subset.queries.name,
        kept,
        leftOut: rows.filter((row) => row.kept === 0),
      },
      answers: subset.qrels && {
        table: subset.qrels.name,
        rows: readAnswers(sql, subset.qrels),
      },
      splits: subset.splits.map((split) => ({
        name: split.name,
        queries: takeQueries(split, kept, name),
      })),
    };
  });
  return {
    name,
    asOf: position,
    rules: {
      ...Object.fromEntries(readRules(sql)),
      roles: await roles.fingerprint(),
    },
    funnel: Object.fromEntries(
      drafts.map(({ queries }) => [
        queries.table,
        countReasons(queries.leftOut),
      ]),
    ),
    groups: { table: roles.groups.name, rows: groups },
    subsets: drafts,
  };
}
