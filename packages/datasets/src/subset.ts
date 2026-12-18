import type { View } from '@eltjs/elt-sqlite';

import { InvalidDeclaration } from './invalid-declaration.ts';

// Hugging Face datasets refuses a config name with any of <>:/\|?*
// (datasets/builder.py:128, naming.py:31); the name also becomes the configs
// `<subset>-corpus` and the folder `qrels/<subset>/` of HfDatasetLayout, so
// only characters safe in a config name, a glob and a path segment pass.
const configName = /^[A-Za-z0-9_-]+$/;

export class Subset {
  readonly name: string;
  readonly corpus: View;
  readonly queries: View;
  readonly qrels: View;

  constructor({
    name,
    corpus,
    queries,
    qrels,
  }: {
    name: string;
    corpus: View;
    queries: View;
    qrels: View;
  }) {
    if (name.trim() === '')
      throw new InvalidDeclaration('A subset needs a name.');
    if (!configName.test(name))
      throw new InvalidDeclaration(
        `Subset ${name} is not a Hugging Face config name: letters, digits, '-' and '_' only.`,
      );
    this.name = name;
    this.corpus = corpus;
    this.queries = queries;
    this.qrels = qrels;
    Object.freeze(this);
  }
}
