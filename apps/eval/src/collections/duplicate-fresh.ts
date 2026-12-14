import { CollectionLoader } from '@capricious/cli/collection';
import { HfDatasetLayout } from '@zukhruf/evals/ranking';

import { dataset, scale } from './agent-backlog.ts';

// The duplicates filed after the snapshot that every system was tuned on
// (#8214), reported beside duplicate-synthetic. Each query is an item's title,
// and the item is in the corpus, so score drops it.
export default new CollectionLoader(
  dataset,
  new HfDatasetLayout({ subset: 'duplicate', split: 'fresh' }),
  scale,
  { ignoreIdenticalIds: true },
);
