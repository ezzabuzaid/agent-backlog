import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { DirFileSystem } from '@zukhruf/fs';

/**
 * No `--local-dir`: it writes the download time into the folder, so the snapshot would change each time.
 * Copy in apps/eval/search/src/hf-download.ts: mirror a change in both.
 */
export async function hfDownload(
  repo: { readonly type: 'dataset' | 'model'; readonly name: string },
  revision: string,
  include: readonly [string, ...string[]],
): Promise<DirFileSystem> {
  const { stdout } = await promisify(execFile)('hf', [
    'download',
    repo.name,
    '--repo-type',
    repo.type,
    '--revision',
    revision,
    ...include.flatMap((glob) => ['--include', glob]),
    '--format',
    'quiet',
  ]);
  return new DirFileSystem(stdout.trim());
}
