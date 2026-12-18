import type { DirFileSystem } from '@zukhruf/fs';

import '../startup.ts';
import { hfDownload } from './hf-download.ts';

export function datasetAt(revision: string): Promise<DirFileSystem> {
  return hfDownload(
    { type: 'dataset', name: 'ezzabuzaid/agent-backlog-search' },
    revision,
    ['*'],
  );
}
