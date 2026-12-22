import {
  DatasetBuilder,
  GroupRoles,
  Split,
  Subset,
} from '@agent-backlog/datasets';

import { destination } from '../../destination.ts';
import queryGroups from '../../silver/query-groups.ts';
import corpus from './corpus.ts';
import keywordQueries from './keyword-queries.ts';
import similarQueries from './similar-queries.ts';

export default new DatasetBuilder({
  name: 'agent-backlog-search',
  warehouse: destination,
  roles: new GroupRoles({
    salt: 'agent-backlog-search',
    devShare: 0.5,
    groups: queryGroups,
  }),
  subsets: [
    new Subset({
      name: 'search',
      corpus,
      queries: keywordQueries,
      features: { project: 'string', automated: 'bool' },
      splits: [
        new Split({ name: 'dev', role: 'dev' }),
        new Split({ name: 'test', role: 'test' }),
      ],
    }),
    new Subset({
      name: 'similar',
      corpus,
      queries: similarQueries,
      features: { project: 'string', automated: 'bool' },
      splits: [
        new Split({ name: 'dev', role: 'dev' }),
        new Split({ name: 'test', role: 'test' }),
      ],
    }),
  ],
  repo: 'ezzabuzaid/agent-backlog-search',
  releases: 'releases/agent-backlog-search',
  card: { prose: 'src/gold/search/card.md' },
  output: 'output/agent-backlog-search',
});
