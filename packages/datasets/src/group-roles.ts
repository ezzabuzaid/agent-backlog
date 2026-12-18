import { hash } from 'node:crypto';

import { type LoadedRow, type RuleResult, UniformRule } from '@eltjs/elt';
import type { SQLiteTable, View } from '@eltjs/elt-sqlite';

import { InvalidDeclaration } from './invalid-declaration.ts';

export type Role = 'dev' | 'test';

const output = {
  role: {
    type: 'text',
    description:
      "The query's role: dev (tune freely) or test (confirm once). NULL unless status is computed.",
  },
} as const;

type Output = typeof output;
type Reads = readonly ['query_id', 'group_key'];

export class GroupRoles extends UniformRule<string, Output, Reads> {
  readonly key = {
    name: 'query_id',
    description: 'The id of the query the role is assigned to.',
  };
  readonly output = output;
  readonly batch = 500;
  readonly concurrency = 1;
  readonly reads: Reads = ['query_id', 'group_key'];
  readonly groups: View | SQLiteTable;
  readonly #salt: string;
  readonly #devShare: number;

  constructor({
    salt,
    devShare,
    groups,
  }: {
    salt: string;
    devShare: number;
    groups: View | SQLiteTable;
  }) {
    super();
    if (!(devShare > 0 && devShare < 1))
      throw new InvalidDeclaration(
        `The dev share must be between 0 and 1, exclusive; got ${devShare}.`,
      );
    this.#salt = salt;
    this.#devShare = devShare;
    this.groups = groups;
    Object.freeze(this);
  }

  read(
    row: LoadedRow<Reads[number]>,
  ): { readonly key: string; readonly input: string } | null {
    const { query_id: query, group_key: group } = row;
    if (typeof query !== 'string' && typeof query !== 'number') return null;
    if (typeof group !== 'string') return null;
    return { key: String(query), input: group };
  }

  async madeBy(): Promise<string> {
    return `sha256(${JSON.stringify(this.#salt)} + ':' + group_key)[0] < ${this.#devShare} * 256 ? 'dev' : 'test'`;
  }

  async compute(
    groups: readonly string[],
  ): Promise<readonly RuleResult<{ readonly role: Role }>[]> {
    return groups.map((group) => ({ value: { role: this.#role(group) } }));
  }

  #role(group: string): Role {
    const first = hash('sha256', `${this.#salt}:${group}`, 'buffer').readUInt8(
      0,
    );
    return first < this.#devShare * 256 ? 'dev' : 'test';
  }
}
