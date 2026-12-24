import {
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

export default new DatasetBuilder({
  name: 'agent-backlog-duplicate-judge',
  roles: new GroupRoles({ ...duplicatesSides, groups }),
  subsets: [
    new Subset({
      name: 'built',
      corpus,
      queries: builtQueries,
      qrels: builtQrels,
      splits: [
        new Split({ name: 'dev', role: 'dev' }),
        new Split({ name: 'test', role: 'test' }),
      ],
    }),
    new Subset({
      name: 'recorded',
      corpus,
      queries: recordedQueries,
      qrels: recordedQrels,
      splits: [
        new Split({ name: 'dev', role: 'dev' }),
        new Split({ name: 'test', role: 'test' }),
      ],
    }),
  ],
  repo: 'ezzabuzaid/agent-backlog-duplicate-judge',
  releases: 'releases/agent-backlog-duplicate-judge',
  card: { prose: 'src/gold/duplicate-judge/card.md' },
  output: 'output/agent-backlog-duplicate-judge',
});
