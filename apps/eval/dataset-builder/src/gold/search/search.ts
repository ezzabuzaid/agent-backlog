import {
  Corpus,
  DatasetBuilder,
  GroupRoles,
  Split,
  Subset,
} from '@capricious/datasets';

import queryGroups from '../../silver/query-groups.ts';
import corpus from './corpus.ts';
import keywordQueries from './keyword-queries.ts';
import similarQueries from './similar-queries.ts';

const documents = new Corpus({ view: corpus });

export default new DatasetBuilder({
  name: 'agent-backlog-search',
  roles: new GroupRoles({
    salt: 'agent-backlog-search',
    devShare: 0.5,
    groups: queryGroups,
  }),
  subsets: [
    new Subset({
      name: 'search',
      corpus: documents,
      queries: keywordQueries,
      features: { project: 'string', automated: 'bool' },
      splits: [
        new Split({ name: 'dev', role: 'dev' }),
        new Split({ name: 'test', role: 'test' }),
      ],
    }),
    new Subset({
      name: 'similar',
      corpus: documents,
      queries: similarQueries,
      features: { project: 'string', automated: 'bool' },
      splits: [
        new Split({ name: 'dev', role: 'dev' }),
        new Split({ name: 'test', role: 'test' }),
      ],
    }),
  ],
  repo: 'ezzabuzaid/agent-backlog-search',
});
