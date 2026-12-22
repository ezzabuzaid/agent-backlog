import type { SQLiteReading, View } from '@eltjs/elt-sqlite';

import type { DraftCorpus } from './draft-corpus.ts';
import {
  type AnswerRow,
  type GroupRow,
  type QueryRow,
  readAnswers,
  readDocuments,
  readGroups,
  readQueries,
} from './gold-rows.ts';
import type { GroupRoles, Role } from './group-roles.ts';
import type { PublishedQuery } from './published-query.ts';
import { releaseFilter } from './split-releases.ts';
import type { Subset } from './subset.ts';
import { readRules } from './warehouse-rules.ts';

type QueryById = readonly [id: string, query: PublishedQuery];

export type DraftSubset = {
  readonly name: string;
  readonly corpus: DraftCorpus;
  readonly answers: readonly AnswerRow[] | undefined;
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
  readonly subsets: readonly DraftSubset[];
};

type Assignment = { readonly group: string; readonly role: Role };

async function assignRoles(
  roles: GroupRoles,
  rows: readonly GroupRow[],
): Promise<(query: string) => Assignment> {
  const roleOf = new Map<string, Role>();
  for (const group of new Set(rows.map(({ group_key }) => group_key))) {
    const [result] = await roles.compute([group]);
    if (result === undefined || !('value' in result))
      throw new Error(`GroupRoles gives the group ${group} no role.`);
    roleOf.set(group, result.value.role);
  }
  const groupsOf = Map.groupBy(rows, ({ query_id }) => query_id);
  return (query) => {
    const groups = groupsOf.get(query) ?? [];
    const [row] = groups;
    const role = row && roleOf.get(row.group_key);
    if (row === undefined || role === undefined || groups.length > 1)
      throw new Error(
        `The query ${query} has ${groups.length} groups in ${roles.groups.name}, and it needs one.`,
      );
    return { group: row.group_key, role };
  };
}

function countReasons(rows: readonly QueryRow[]): Record<string, number> {
  const reasons = rows.flatMap((row) => (row.kept === 0 ? [row.reason] : []));
  return Object.fromEntries(
    [...Map.groupBy(reasons, (reason) => reason)]
      .map(([reason, { length }]) => [reason, length] as const)
      .sort(([one], [other]) => (one < other ? -1 : 1)),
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
  const assignmentOf = await assignRoles(roles, readGroups(sql, roles.groups));
  const funnel: Record<string, Record<string, number>> = {};
  const corpora = new Map<View, DraftCorpus>();
  const drafts = subsets.map((subset): DraftSubset => {
    const rows = readQueries(sql, subset.queries);
    funnel[subset.queries.name] = countReasons(rows);
    const queries = rows.flatMap((row): QueryById[] => {
      if (row.kept === 0) return [];
      const { _id, text, at } = row;
      return [[_id, { text, at, release: name, ...assignmentOf(_id) }]];
    });
    return {
      name: subset.name,
      corpus: corpora.getOrInsertComputed(subset.corpus, (view) => ({
        path:
          corpora.size === 0
            ? 'corpus.parquet'
            : `corpus/${subset.name}.parquet`,
        documents: readDocuments(sql, view),
      })),
      answers: subset.qrels && readAnswers(sql, subset.qrels),
      splits: subset.splits.map((split) => {
        const takes = releaseFilter(split, name);
        return {
          name: split.name,
          queries: queries.filter(
            ([, { role, release }]) => role === split.role && takes(release),
          ),
        };
      }),
    };
  });
  return {
    name,
    asOf: position,
    rules: {
      ...Object.fromEntries(readRules(sql)),
      roles: await roles.fingerprint(),
    },
    funnel,
    subsets: drafts,
  };
}
