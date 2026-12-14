import { CollectionLoader } from '@capricious/cli/collection';
import { HfDatasetLayout } from '@zukhruf/evals/ranking';

import { dataset, scale } from './agent-backlog.ts';

// Each query is an item's title, and the item is in the corpus, so score drops
// it.
export default new CollectionLoader(
  dataset,
  new HfDatasetLayout({ subset: 'duplicate', split: 'test' }),
  scale,
  { ignoreIdenticalIds: true },
);
