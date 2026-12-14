import { CollectionLoader } from '@capricious/cli/collection';
import { HfDatasetLayout } from '@zukhruf/evals/ranking';

import { dataset, scale } from './agent-backlog.ts';

// The similar lookups made after the snapshot that every system was tuned on
// (#8214), reported beside similar-synthetic.
export default new CollectionLoader(
  dataset,
  new HfDatasetLayout({ subset: 'similar', split: 'fresh' }),
  scale,
  { ignoreIdenticalIds: false },
);
