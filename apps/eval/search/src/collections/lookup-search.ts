import { CollectionLoader } from '@capricious/cli/collection';
import { HfDatasetLayout } from '@zukhruf/evals/ranking';

import { lookupQuery } from '../search/lookup-query.ts';
import { dataset, grades } from './agent-backlog.ts';

// The lookups that ran list --search. dev is where the systems are compared
// and a change is picked; test and fresh are held out by
// decisions/lookup-search-confirm.ts. fresh holds the lookups made after the
// snapshot that every system was tuned on (#8214): neither their ids nor their
// texts are in it.
export default new CollectionLoader(
  dataset,
  (split) =>
    new HfDatasetLayout({ subset: 'search', split, queries: lookupQuery }),
  grades,
  { ignoreIdenticalIds: false, splits: ['dev', 'test', 'fresh'] },
);
