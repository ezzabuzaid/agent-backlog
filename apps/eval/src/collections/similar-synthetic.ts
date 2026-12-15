import { CollectionLoader } from '@capricious/cli/collection';
import { HfDatasetLayout } from '@zukhruf/evals/ranking';

import { dataset, scale } from './agent-backlog.ts';

// #8214's synthetic similar lookups: each written by a model from the item it
// should find.
export default new CollectionLoader(
  dataset,
  (split) => new HfDatasetLayout({ subset: 'similar-synthetic', split }),
  scale,
  { ignoreIdenticalIds: false, splits: ['test'] },
);
