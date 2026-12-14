import { CollectionLoader } from '@capricious/cli/collection';
import { HfDatasetLayout } from '@zukhruf/evals/ranking';

import { dataset, scale } from './agent-backlog.ts';

// The search lookups made after the snapshot that every system was tuned on
// (#8214): neither their ids nor their texts are in it.
export default new CollectionLoader(
  dataset,
  new HfDatasetLayout({ subset: 'search', split: 'fresh' }),
  scale,
  { ignoreIdenticalIds: false },
);
