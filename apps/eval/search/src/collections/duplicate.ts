import { CollectionLoader, HumanGrades } from '@capricious/cli/collection';
import { HfDatasetLayout } from '@zukhruf/evals/ranking';

import { duplicates } from './agent-backlog.ts';

// Each query is an item's title, and the item is in the corpus, so the run
// leaves it out at retrieval and score drops it. dev is where the systems are
// compared and a change is picked; test is held out by
// decisions/duplicate-confirm.ts.
export default new CollectionLoader(
  duplicates,
  (split) => new HfDatasetLayout({ subset: 'duplicate', split }),
  // A pair of the dataset is a 1, and the judge of the other pairs answers 0 or 1.
  new HumanGrades({ relevance: 'binary', relevanceLevel: 1 }),
  { ignoreIdenticalIds: true, splits: ['dev', 'test'] },
);
