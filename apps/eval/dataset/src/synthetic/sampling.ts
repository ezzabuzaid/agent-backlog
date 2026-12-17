import { hash } from 'node:crypto';

import { type Document } from './prompt.ts';

/** The words of a text, lowercased, as letters and digits. */
export function tokens(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

/** The share of the query's tokens that the item's title or text holds. */
export function overlap(query: string, item: Document): number {
  const words = tokens(query);
  if (words.length === 0) return 0;
  const vocabulary = new Set(tokens(`${item.title}\n${item.text}`));
  return words.filter((word) => vocabulary.has(word)).length / words.length;
}

/** The p-th quantile of the values, with linear interpolation as numpy's default. */
export function quantile(values: readonly number[], p: number): number {
  const sorted = values.toSorted((a, b) => a - b);
  const at = (sorted.length - 1) * p;
  const below = Math.floor(at);
  const above = Math.min(below + 1, sorted.length - 1);
  return sorted[below]! + (sorted[above]! - sorted[below]!) * (at - below);
}

/** The values in an order that the seed alone sets: by sha256 of seed and id. */
export function seeded<T>(
  values: readonly T[],
  id: (value: T) => string,
  seed: string,
): T[] {
  const key = (value: T) => hash('sha256', `${seed}:${id(value)}`, 'hex');
  return values
    .map((value) => ({ value, key: key(value) }))
    .toSorted((a, b) => {
      if (a.key < b.key) return -1;
      if (a.key > b.key) return 1;
      return 0;
    })
    .map(({ value }) => value);
}

/**
 * `count` items in the status mix of the real answers of a job, in the seeded
 * order, none of them excluded (the items of the examples).
 */
export function sampleTargets({
  items,
  done,
  doneShare,
  exclude,
  count,
  seed,
}: {
  readonly items: readonly Document[];
  readonly done: ReadonlySet<string>;
  readonly doneShare: number;
  readonly exclude: ReadonlySet<string>;
  readonly count: number;
  readonly seed: string;
}): Document[] {
  const order = seeded(
    items.filter(({ id }) => !exclude.has(id)),
    ({ id }) => id,
    seed,
  );
  const doneCount = Math.round(count * doneShare);
  return [
    ...order.filter(({ id }) => done.has(id)).slice(0, doneCount),
    ...order.filter(({ id }) => !done.has(id)).slice(0, count - doneCount),
  ];
}
