import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { PresenceGroup } from '@zukhruf/fs';

/**
 * The folder of the search indexes: files that a run can build again, each
 * named by the snapshot of the collection it was built from. Everything that
 * cannot be built again for free stays out of it.
 */
export class IndexFolder {
  readonly path: string;
  /** The runs that hold a snapshot: each name is its prefix and an id. */
  readonly readers: PresenceGroup;

  constructor(path: string) {
    this.path = path;
    this.readers = new PresenceGroup(join(path, 'readers'));
  }

  /** The path of the index of a snapshot that `name` tells from its others. */
  indexPath(snapshot: string, name: string) {
    return join(this.path, this.prefix(snapshot) + name);
  }

  /**
   * Keeps the files of a snapshot until the handle is disposed or the process
   * ends, however it ends. Creates the folder.
   */
  async hold(snapshot: string): Promise<AsyncDisposable> {
    return await this.readers.join(this.prefix(snapshot) + randomUUID(), {
      clock: globalThis,
    });
  }

  /**
   * What the name of each file of a snapshot starts with. A snapshot can hold
   * a slash, as a Hugging Face one does.
   */
  prefix(snapshot: string) {
    return `${encodeURIComponent(snapshot)}.`;
  }
}

/** The indexes that the systems of this project read. */
export const indexes = new IndexFolder(
  fileURLToPath(new URL('../../output/cache/elt/', import.meta.url)),
);
