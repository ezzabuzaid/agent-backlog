import type { View } from '@eltjs/elt-sqlite';

import { InvalidDeclaration } from './invalid-declaration.ts';
import type { Split } from './split.ts';

// Hugging Face datasets refuses a config name with any of <>:/\|?*
// (datasets/builder.py:128, naming.py:31); the name also becomes the configs
// `<subset>-corpus` and the folder `qrels/<subset>/` of HfDatasetLayout, so
// only characters safe in a config name, a glob and a path segment pass.
const configName = /^[A-Za-z0-9_-]+$/;

export class Subset {
  readonly name: string;
  readonly corpus: View;
  readonly queries: View;
  // Absent when the dataset ships no answers and its evaluation judges them.
  readonly qrels: View | undefined;
  readonly splits: readonly Split[];

  constructor({
    name,
    corpus,
    queries,
    qrels,
    splits,
  }: {
    name: string;
    corpus: View;
    queries: View;
    qrels?: View;
    splits: readonly Split[];
  }) {
    if (name.trim() === '')
      throw new InvalidDeclaration('A subset needs a name.');
    if (!configName.test(name))
      throw new InvalidDeclaration(
        `Subset ${name} is not a Hugging Face config name: letters, digits, '-' and '_' only.`,
      );
    if (splits.length === 0)
      throw new InvalidDeclaration(`Subset ${name} needs at least one split.`);
    const splitNames = splits.map((split) => split.name);
    if (new Set(splitNames).size !== splitNames.length)
      throw new InvalidDeclaration(
        `Subset ${name} names a split more than once: ${splitNames.join(', ')}.`,
      );
    this.name = name;
    this.corpus = corpus;
    this.queries = queries;
    this.qrels = qrels;
    this.splits = Object.freeze([...splits]);
    Object.freeze(this);
  }
}
