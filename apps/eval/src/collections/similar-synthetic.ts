import { CollectionLoader } from '@capricious/cli/collection';
import { HfDatasetLayout } from '@zukhruf/evals/ranking';

import { dataset, scale } from './agent-backlog.ts';

// #8214's synthetic similar lookups: each written by a model from the item it
// should find. Used only when build/gate-8214.ts passes it.
export default new CollectionLoader(
  dataset,
  new HfDatasetLayout({ subset: 'similar-synthetic', split: 'test' }),
  scale,
  { ignoreIdenticalIds: false },
);
