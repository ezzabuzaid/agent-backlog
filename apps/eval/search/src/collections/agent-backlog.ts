import { hfDownload } from '../hf-download.ts';

// The local Hub of apps/eval/dataset-builder/compose.dev.yml. Its volume is
// disposable, so a commit id does not survive there and each dataset is read
// at main: a stage keys its result by the content of the files.
const hub = 'http://127.0.0.1:18182';

export const [searches, duplicates, duplicateJudge] = await Promise.all([
  hfDownload(
    hub,
    { type: 'dataset', name: 'ezzabuzaid/agent-backlog-search' },
    'main',
    ['*'],
  ),
  hfDownload(
    hub,
    { type: 'dataset', name: 'ezzabuzaid/agent-backlog-duplicates' },
    'main',
    ['*'],
  ),
  hfDownload(
    hub,
    { type: 'dataset', name: 'ezzabuzaid/agent-backlog-duplicate-judge' },
    'main',
    ['*'],
  ),
]);
