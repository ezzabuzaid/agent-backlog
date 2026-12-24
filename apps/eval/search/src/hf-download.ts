import { execFile } from 'node:child_process';

import { DirFileSystem } from '@zukhruf/fs';

/**
 * The files of a Hugging Face repository that the globs name, read from the
 * Hub at the URL `hub`, in the folder of the commit in huggingface_hub's
 * cache, which `hf download` prints (@zukhruf/fs ADR 0018). Every repository
 * here is read without a sign-in, so no Hub gets the `HF_TOKEN` of the shell.
 * No `--local-dir`: it writes the time of the download into the folder, so the
 * folder's snapshot would change at each download.
 */
export async function hfDownload(
  hub: string,
  repo: { readonly type: 'dataset' | 'model'; readonly name: string },
  revision: string,
  include: readonly [string, ...string[]],
): Promise<DirFileSystem> {
  const { promise, resolve, reject } = Promise.withResolvers<string>();
  execFile(
    'hf',
    [
      'download',
      repo.name,
      '--repo-type',
      repo.type,
      '--revision',
      revision,
      ...include.flatMap((glob) => ['--include', glob]),
      '--format',
      'quiet',
    ],
    {
      env: {
        ...process.env,
        HF_ENDPOINT: hub,
        HF_HUB_DISABLE_IMPLICIT_TOKEN: '1',
      },
    },
    (error, stdout) => {
      if (error === null) resolve(stdout);
      else reject(error);
    },
  );
  const folder = await promise;
  return new DirFileSystem(folder.trim());
}
