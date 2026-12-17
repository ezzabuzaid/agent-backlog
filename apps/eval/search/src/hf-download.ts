import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { DirFileSystem } from '@zukhruf/fs';

/**
 * The files of a Hugging Face repository at a commit that the globs name, in
 * the folder of that commit in huggingface_hub's cache, which `hf download`
 * prints (@zukhruf/fs ADR 0018). The `hf` CLI reads `HF_TOKEN` itself. No
 * `--local-dir`: it writes the time of the download into the folder, so the
 * folder's snapshot would change at each download.
 *
 * apps/eval/dataset/src/dataset/hf-download.ts holds the source of this copy
 * (docs/copied-code.md C18).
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
