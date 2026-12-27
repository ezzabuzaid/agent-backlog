import {
  Corpus,
  DatasetBuilder,
  GroupRoles,
  Split,
  Subset,
} from '@capricious/datasets';

import builtQrels from './built-qrels.ts';
import builtQueries from './built-queries.ts';
import corpus from './corpus.ts';
import groups from './groups.ts';
import recordedQrels from './recorded-qrels.ts';
import recordedQueries from './recorded-queries.ts';
import { duplicatesSides } from './sides/duplicates-sides.ts';

const documents = new Corpus({ view: corpus });

export default new DatasetBuilder({
  name: 'agent-backlog-duplicate-judge',
  roles: new GroupRoles({ ...duplicatesSides, groups }),
  subsets: [
    new Subset({
      name: 'built',
      corpus: documents,
      queries: builtQueries,
      qrels: builtQrels,
      splits: [
        new Split({ name: 'dev', role: 'dev' }),
        new Split({ name: 'test', role: 'test' }),
      ],
    }),
    new Subset({
      name: 'recorded',
      corpus: documents,
      queries: recordedQueries,
      qrels: recordedQrels,
      splits: [
        new Split({ name: 'dev', role: 'dev' }),
        new Split({ name: 'test', role: 'test' }),
      ],
    }),
  ],
  repo: 'ezzabuzaid/agent-backlog-duplicate-judge',
});
