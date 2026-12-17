import { DatasetCard, type Features } from '@zukhruf/evals/hugging-face';

// The card of each builder, before its HfDatasetLayout writes merge into it
// the configs and the features of each subset and split they write.

export const CARD = 'README.md';

/** The file of each corpus item's history that lookup-context.ts writes. */
export const ITEM_HISTORY = 'item-history.jsonl';

// The columns of a lookup's queries row once lookup-context.ts adds the
// context of its search. apps/eval/search/src/search/lookup-query.ts reads the
// same columns (its lookupQuery's features): mirror a change in both.
const LOOKUP_QUERY: Features = new Map([
  ['_id', { dtype: 'string' }],
  ['text', { dtype: 'string' }],
  ['at', { dtype: 'string' }],
  ['session', { dtype: 'string' }],
]);

// A row of item-history.jsonl, as apps/eval/search/src/search/item-history.ts
// parses it.
const HISTORY: Features = new Map([
  ['_id', { dtype: 'string' }],
  ['created_at_ms', { dtype: 'int64' }],
  [
    'events',
    {
      list: {
        struct: new Map([
          ['session', { dtype: 'string' }],
          ['at_ms', { dtype: 'int64' }],
        ]),
      },
    },
  ],
]);

/**
 * The card a new snapshot starts from (build-collections.ts): it names
 * duplicate's queries file first, so the duplicate subset's queries, items'
 * titles, go apart from the lookups' shared queries.jsonl.
 */
export function snapshotCard(): DatasetCard {
  return DatasetCard.parse(CARD, '---\n---\n').withSplit(
    'duplicate-queries',
    'queries',
    'duplicate/queries.jsonl',
  );
}

/**
 * The card of the snapshot with a split of each subset's queries config for
 * each split (fresh-collections.ts): a config of several splits is read by
 * the split's name, so dev and test name the shared files that the only split
 * named before, and fresh names the file of the fresh queries.
 */
export function withFreshSplits(card: DatasetCard): DatasetCard {
  return withSplits(
    withSplits(card, 'queries.jsonl', ['dev', 'test'], {
      path: 'fresh-queries.jsonl',
      configs: 2,
    }),
    'duplicate/queries.jsonl',
    ['test'],
    { path: 'duplicate/fresh-queries.jsonl', configs: 1 },
  );
}

/**
 * The card with a queries config for each synthetic subset
 * (synthetic-collections.ts): HfDatasetLayout writes a subset's queries to the
 * file its config names, so queries.jsonl keeps its bytes.
 */
export function withSyntheticQueries(
  card: DatasetCard,
  subsets: readonly string[],
): DatasetCard {
  return subsets.reduce(
    (next, subset) =>
      next.withSplit(`${subset}-queries`, 'queries', `${subset}/queries.jsonl`),
    card,
  );
}

/**
 * The card with the lookup columns as the features of each config that names
 * one of the queries files, and item-history.jsonl as a config of its own
 * (lookup-context.ts).
 */
export function withLookupContext(
  card: DatasetCard,
  queries: readonly string[],
): DatasetCard {
  const lookups = card
    .names()
    .filter((config) =>
      [...(card.dataFiles(config)?.values() ?? [])]
        .flat()
        .some((path) => queries.includes(path)),
    );
  if (lookups.length === 0)
    throw new Error(`${CARD} names none of ${queries.join(', ')}.`);
  return lookups
    .reduce((next, config) => next.withFeatures(config, LOOKUP_QUERY), card)
    .withSplit('item-history', 'train', ITEM_HISTORY)
    .withFeatures('item-history', HISTORY);
}

// The card with the splits added to each config whose `queries` split names
// the file.
function withSplits(
  card: DatasetCard,
  file: string,
  splits: readonly string[],
  freshSplit: { readonly path: string; readonly configs: number },
): DatasetCard {
  const configs = card.names().filter((config) => {
    const paths = card.dataFiles(config)?.get('queries');
    return paths?.length === 1 && paths[0] === file;
  });
  if (configs.length !== freshSplit.configs)
    throw new Error(
      `${CARD} names ${file} as the queries split of ${configs.length} configs, not ${freshSplit.configs}.`,
    );
  return configs.reduce(
    (next, config) =>
      [
        ...splits.map((split) => [split, file] as const),
        ['fresh', freshSplit.path] as const,
      ].reduce(
        (withSplit, [split, path]) => withSplit.withSplit(config, split, path),
        next,
      ),
    card,
  );
}
