import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { DirFileSystem } from '@zukhruf/fs';

// A copy of apps/eval/search/src/hf-download.ts, for datasets only. A fix goes to both.
export async function hfDownload(
  repo: string,
  revision: string,
  include: readonly [string, ...string[]],
): Promise<DirFileSystem> {
  const { stdout } = await promisify(execFile)('hf', [
    'download',
    repo,
    '--repo-type',
    'dataset',
    '--revision',
    revision,
    ...include.flatMap((glob) => ['--include', glob]),
    '--format',
    'quiet',
  ]);
  return new DirFileSystem(stdout.trim());
}
