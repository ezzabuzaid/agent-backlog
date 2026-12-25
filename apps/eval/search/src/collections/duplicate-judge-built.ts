import { CollectionLoader, HumanGrades } from '@capricious/cli/collection';
import { HfDatasetLayout } from '@zukhruf/evals/ranking';

import { duplicateJudge } from './agent-backlog.ts';

// Pairs cut out of single tickets, so the way a pair is made gives its answer.
// They check a judge of duplicates; no system searches them.
export default new CollectionLoader(
  duplicateJudge,
  (split) => new HfDatasetLayout({ subset: 'built', split }),
  new HumanGrades({ relevance: 'binary', relevanceLevel: 1 }),
  { ignoreIdenticalIds: false, splits: ['dev', 'test'] },
);
