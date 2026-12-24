import { glob, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';

import { isErrno } from '@zukhruf/fs';

import type { IndexFolder } from './index-folder.ts';

/**
 * Removes the indexes that nothing reads. No system imports this file:
 * capricious keys a system's results by the files it imports, so an edit here
 * must not make them stale.
 */
export class IndexPruner {
  readonly #indexes: IndexFolder;

  constructor(indexes: IndexFolder) {
    this.#indexes = indexes;
  }

  /**
   * Removes the index files of each snapshot that is not in `snapshots` and
   * that no run holds, as `hf cache prune` and `dvc gc -w` remove what the
   * workspace does not reference. With `dryRun` it only tells what it would
   * remove.
   */
  async prune(
    snapshots: Iterable<string>,
    { dryRun }: { readonly dryRun: boolean },
  ) {
    const { path: folder, readers } = this.#indexes;
    // The files before the holds: a run holds its snapshot before it writes a
    // file, so a file of a build that runs is never listed without its hold.
    // In name order an index comes before its -wal, and SQLite ignores the -wal
    // of an index that is gone, if the removal stops between the two.
    const names = await Array.fromAsync(glob('*.sqlite*', { cwd: folder }));
    const holds = await readers.members();
    const prefixes = [
      ...Iterator.from(snapshots).map((snapshot) =>
        this.#indexes.prefix(snapshot),
      ),
      ...holds.map((hold) => hold.slice(0, hold.lastIndexOf('.') + 1)),
    ];
    const kept: string[] = [];
    const removed: { readonly name: string; readonly bytes: number }[] = [];
    for (const name of names.toSorted()) {
      if (prefixes.some((prefix) => name.startsWith(prefix))) {
        kept.push(name);
        continue;
      }
      const path = join(folder, name);
      try {
        const { size: bytes } = await stat(path);
        if (!dryRun) await rm(path);
        removed.push({ name, bytes });
      } catch (error) {
        // SQLite deletes a -wal and a -shm itself when the last connection
        // closes, and another prune can be first.
        if (!isErrno(error, 'ENOENT')) throw error;
      }
    }
    if (!dryRun) await readers.sweep({ clock: globalThis });
    return { kept, removed };
  }
}
