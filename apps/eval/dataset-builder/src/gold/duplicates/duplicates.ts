import {
  DatasetBuilder,
  GroupRoles,
  Split,
  Subset,
} from '@agent-backlog/datasets';

import duplicateGroups from '../../silver/duplicate-groups.ts';
import corpus from './corpus.ts';
import mergedLaterQrels from './merged-later-qrels.ts';
import mergedLaterQueries from './merged-later-queries.ts';
import qrels from './qrels.ts';
import queries from './queries.ts';

export default new DatasetBuilder({
  name: 'agent-backlog-duplicates',
  roles: new GroupRoles({
    salt: 'agent-backlog-duplicates',
    devShare: 0.5,
    groups: duplicateGroups,
  }),
  subsets: [
    new Subset({
      name: 'duplicate',
      corpus,
      queries,
      qrels,
      splits: [
        new Split({ name: 'dev', role: 'dev' }),
        new Split({ name: 'test', role: 'test' }),
      ],
    }),
    new Subset({
      name: 'merged-later',
      corpus,
      queries: mergedLaterQueries,
      qrels: mergedLaterQrels,
      splits: [
        new Split({ name: 'dev', role: 'dev' }),
        new Split({ name: 'test', role: 'test' }),
      ],
    }),
  ],
  repo: 'ezzabuzaid/agent-backlog-duplicates',
  releases: 'releases/agent-backlog-duplicates',
  card: { prose: 'src/gold/duplicates/card.md' },
  output: 'output/agent-backlog-duplicates',
});
