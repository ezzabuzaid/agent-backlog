import { readFile, readdir } from 'node:fs/promises';

import { CompositeDataset } from '@eltjs/elt';
import type { SQLiteDestination, SQLiteTable, View } from '@eltjs/elt-sqlite';

import { assembleRelease } from './draft-release.ts';
import type { GroupRoles } from './group-roles.ts';
import { InvalidDeclaration } from './invalid-declaration.ts';
import { checkRelease } from './release-checks.ts';
import { writeRelease } from './release-folder.ts';
import type { ReleaseLock } from './release-lock.ts';
import { replaceFolder } from './replace-folder.ts';
import type { Subset } from './subset.ts';

const repoId = /^[\w.-]+\/[\w.-]+$/;

export class DatasetBuilder extends CompositeDataset<SQLiteTable> {
  readonly name: string;
  readonly members: readonly [View, ...View[]];
  readonly #warehouse: SQLiteDestination;
  readonly #roles: GroupRoles;
  readonly #subsets: readonly Subset[];
  readonly #releases: string;
  readonly #prose: string;
  readonly #output: string;

  constructor({
    name,
    warehouse,
    roles,
    subsets,
    repo,
    releases,
    card,
    output,
  }: {
    name: string;
    warehouse: SQLiteDestination;
    roles: GroupRoles;
    subsets: readonly Subset[];
    repo: string;
    releases: string;
    card: { prose: string };
    output: string;
  }) {
    super();
    if (name.trim() === '')
      throw new InvalidDeclaration('A dataset needs a name.');
    const [first, ...rest] = new Set(
      subsets.flatMap(({ corpus, queries, qrels }) =>
        qrels === undefined ? [corpus, queries] : [corpus, queries, qrels],
      ),
    );
    if (first === undefined)
      throw new InvalidDeclaration(
        `Dataset ${name} needs at least one subset.`,
      );
    const subsetNames = subsets.map((subset) => subset.name);
    if (new Set(subsetNames).size !== subsetNames.length)
      throw new InvalidDeclaration(
        `Dataset ${name} names a subset more than once: ${subsetNames.join(', ')}.`,
      );
    if (!repoId.test(repo))
      throw new InvalidDeclaration(
        `Dataset ${name} has the repo ${repo}; a Hugging Face repo is owner/name.`,
      );
    this.name = name;
    this.members = Object.freeze([first, ...rest] as const);
    this.#warehouse = warehouse;
    this.#roles = roles;
    this.#subsets = Object.freeze([...subsets]);
    this.#releases = releases;
    this.#prose = card.prose;
    this.#output = output;
    Object.freeze(this);
  }

  async build(): Promise<ReleaseLock> {
    const records = (await readdir(this.#releases)).filter((file) =>
      file.endsWith('.json'),
    );
    if (records.length > 0)
      throw new Error(
        `Dataset ${this.name} has the frozen releases ${records.join(', ')} in ${this.#releases}, and frozen releases are not built yet.`,
      );
    const prose = await readFile(this.#prose, 'utf8');
    const answer = this.#warehouse.reading();
    if ('expired' in answer)
      throw new Error(
        `Dataset ${this.name} cannot read its warehouse: ${answer.expired}`,
      );
    using reading = answer;
    const release = await assembleRelease(reading, {
      roles: this.#roles,
      subsets: this.#subsets,
    });
    const checks = checkRelease(this.name, release);
    return await replaceFolder(this.#output, (folder) =>
      writeRelease(release, { checks, prose, folder }),
    );
  }
}
