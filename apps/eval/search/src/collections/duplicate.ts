import { CollectionLoader } from '@capricious/cli/collection';
import { HfDatasetLayout } from '@zukhruf/evals/ranking';

import { dataset, grades } from './agent-backlog.ts';

// Each query is an item's title, and the item is in the corpus, so score drops
// it. There is no dev split (#8233): test is where the systems are compared,
// and fresh, the duplicates filed after the snapshot that every system was
// tuned on (#8214), is held out by decisions/duplicate-confirm.ts.
export default new CollectionLoader(
  dataset,
  (split) => new HfDatasetLayout({ subset: 'duplicate', split }),
  grades,
  { ignoreIdenticalIds: true, splits: ['test', 'fresh'] },
);
