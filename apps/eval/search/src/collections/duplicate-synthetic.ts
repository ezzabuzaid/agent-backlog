import { CollectionLoader } from '@capricious/cli/collection';
import { HfDatasetLayout } from '@zukhruf/evals/ranking';

import { dataset, grades } from './agent-backlog.ts';

// #8214's synthetic duplicate titles. A title's target is the item it was
// written from, and its query id is no item's id, so score keeps every target.
export default new CollectionLoader(
  dataset,
  (split) => new HfDatasetLayout({ subset: 'duplicate-synthetic', split }),
  grades,
  { ignoreIdenticalIds: false, splits: ['test'] },
);
