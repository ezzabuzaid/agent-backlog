import { CollectionLoader, NoGrades } from '@capricious/cli/collection';
import { HfDatasetLayout } from '@zukhruf/evals/ranking';

import { searches } from './agent-backlog.ts';

// The lookups that ran items list --similar. The dataset ships no answers, so a
// judge grades what the systems find. dev is where the systems are compared
// and a change is picked; test is held out by
// decisions/lookup-similar-confirm.ts.
export default new CollectionLoader(
  searches,
  (split) => new HfDatasetLayout({ subset: 'similar', split }),
  new NoGrades(),
  { ignoreIdenticalIds: false, splits: ['dev', 'test'] },
);
