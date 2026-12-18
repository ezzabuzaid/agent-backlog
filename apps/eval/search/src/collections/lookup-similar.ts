import { CollectionLoader } from '@capricious/cli/collection';
import { HfDatasetLayout } from '@zukhruf/evals/ranking';

import { lookupQuery } from '../search/lookup-query.ts';
import { dataset, grades } from './agent-backlog.ts';

// The lookups that ran list --similar. dev is where the systems are compared
// and a change is picked; test and fresh are held out by
// decisions/lookup-similar-confirm.ts. fresh holds the lookups made after the
// snapshot that every system was tuned on (#8214).
export default new CollectionLoader(
  dataset,
  (split) =>
    new HfDatasetLayout({ subset: 'similar', split, queries: lookupQuery }),
  grades,
  { ignoreIdenticalIds: false, splits: ['dev', 'test', 'fresh'] },
);
