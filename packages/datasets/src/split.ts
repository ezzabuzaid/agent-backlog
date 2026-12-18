import type { Role } from './group-roles.ts';
import { InvalidDeclaration } from './invalid-declaration.ts';

export type Releases = 'all' | 'closed' | 'newest' | readonly string[];

// The split names Hugging Face datasets accepts (datasets/naming.py:29).
const splitName = /^\w+(\.\w+)*$/;

export class Split {
  readonly name: string;
  readonly role: Role;
  readonly releases: Releases;
  // The fewest queries the split may hold, from the power calculation.
  readonly minimum: number;

  constructor({
    name,
    role,
    releases = 'all',
    minimum,
  }: {
    name: string;
    role: Role;
    releases?: Releases;
    minimum: number;
  }) {
    if (name.trim() === '')
      throw new InvalidDeclaration('A split needs a name.');
    if (!splitName.test(name))
      throw new InvalidDeclaration(
        `Split ${name} is not a Hugging Face split name: letters, digits and '_', joined by '.'.`,
      );
    if (role !== 'dev' && role !== 'test')
      throw new InvalidDeclaration(
        `Split ${name} has role ${String(role)}; a role is dev or test.`,
      );
    if (!(Number.isInteger(minimum) && minimum > 0))
      throw new InvalidDeclaration(
        `Split ${name} needs a positive whole minimum; got ${minimum}.`,
      );
    if (typeof releases !== 'string') {
      if (releases.length === 0)
        throw new InvalidDeclaration(
          `Split ${name} names no release; omit releases to take them all.`,
        );
      if (new Set(releases).size !== releases.length)
        throw new InvalidDeclaration(
          `Split ${name} names a release more than once: ${releases.join(', ')}.`,
        );
    }
    this.name = name;
    this.role = role;
    this.releases =
      typeof releases === 'string' ? releases : Object.freeze([...releases]);
    this.minimum = minimum;
    Object.freeze(this);
  }
}
