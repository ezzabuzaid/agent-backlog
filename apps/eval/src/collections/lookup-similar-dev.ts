import { CollectionLoader } from '@capricious/cli/collection';
import { HfDatasetLayout } from '@zukhruf/evals/ranking';

import { dataset, scale } from './agent-backlog.ts';

export default new CollectionLoader(
  dataset,
  new HfDatasetLayout({ subset: 'similar', split: 'dev' }),
  scale,
  { ignoreIdenticalIds: false },
);
