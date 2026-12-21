import { InvalidDeclaration } from './invalid-declaration.ts';

export class Release {
  readonly name: string;
  // A query belongs to the first release whose build saw it, so a late query
  // joins the next open release and a closed one never changes.
  readonly cutOff: Date;

  constructor({ name, cutOff }: { name: string; cutOff: Date }) {
    if (name.trim() === '')
      throw new InvalidDeclaration('A release needs a name.');
    if (Number.isNaN(cutOff.getTime()))
      throw new InvalidDeclaration(
        `Release ${name} has an invalid cut-off date.`,
      );
    this.name = name;
    this.cutOff = new Date(cutOff);
    Object.freeze(this);
  }
}
