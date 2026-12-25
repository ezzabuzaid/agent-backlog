import { CollectionLoader, HumanGrades } from '@capricious/cli/collection';
import { HfDatasetLayout } from '@zukhruf/evals/ranking';

import { duplicateJudge } from './agent-backlog.ts';

// Pairs that were recorded as the same work when one ticket was closed, each
// text as it was filed. test is absent because decisions/duplicate-confirm.ts
// holds its pairs out until Ezz allows them.
export default new CollectionLoader(
  duplicateJudge,
  (split) => new HfDatasetLayout({ subset: 'recorded', split }),
  new HumanGrades({ relevance: 'binary', relevanceLevel: 1 }),
  { ignoreIdenticalIds: false, splits: ['dev'] },
);
