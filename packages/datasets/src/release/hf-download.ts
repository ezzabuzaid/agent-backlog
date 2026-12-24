import { execFile } from 'node:child_process';

import { DirFileSystem } from '@zukhruf/fs';

// A copy of apps/eval/search/src/hf-download.ts, for datasets only. A fix goes to
// every copy that docs/copied-code.md names.
export async function hfDownload(
  repo: string,
  revision: string,
  include: readonly [string, ...string[]],
): Promise<DirFileSystem> {
  const { promise, resolve, reject } = Promise.withResolvers<string>();
  execFile(
    'hf',
    [
      'download',
      repo,
      '--repo-type',
      'dataset',
      '--revision',
      revision,
      ...include.flatMap((glob) => ['--include', glob]),
      '--format',
      'quiet',
    ],
    (error, stdout) => {
      if (error === null) resolve(stdout);
      else reject(error);
    },
  );
  const folder = await promise;
  return new DirFileSystem(folder.trim());
}
