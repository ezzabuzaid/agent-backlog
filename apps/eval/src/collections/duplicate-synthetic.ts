import { CollectionLoader } from '@capricious/cli/collection';
import { HfDatasetLayout } from '@zukhruf/evals/ranking';

import { dataset, scale } from './agent-backlog.ts';

// #8214's synthetic duplicate titles, used only when build/gate-8214.ts passes
// them. A title's target is the item it was written from, and its query id is
// no item's id, so score keeps every target.
export default new CollectionLoader(
  dataset,
  new HfDatasetLayout({ subset: 'duplicate-synthetic', split: 'test' }),
  scale,
  { ignoreIdenticalIds: false },
);
