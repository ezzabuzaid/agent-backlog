import type { DirFileSystem } from '@zukhruf/fs';

import '../startup.ts';
import { hfDownload } from './hf-download.ts';

/**
 * Every file of the private dataset at the commit: a builder reads its card,
 * corpus, queries and qrels.
 */
export function datasetAt(revision: string): Promise<DirFileSystem> {
  return hfDownload(
    { type: 'dataset', name: 'ezzabuzaid/agent-backlog-search' },
    revision,
    ['*'],
  );
}
