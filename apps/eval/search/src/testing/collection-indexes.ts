import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import { Socket } from 'node:net';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { open } from '@zukhruf/sqlite-open';
import { MockEmbeddingModelV4 } from 'ai/test';
import { z } from 'zod';

import { CollectionIndexes } from '../indexing/collection-index.ts';
import { IndexFolder } from '../indexing/index-folder.ts';

/**
 * The indexes of a run in `folder`, whose embedding model is a stand-in that
 * gives every text one direction.
 */
export function standInIndexes(folder: string) {
  const cache = join(folder, 'model-cache.sqlite');
  open(cache).close();
  return new CollectionIndexes({
    folder: new IndexFolder(join(folder, 'elt')),
    paidCache: new URL('?mode=rw', pathToFileURL(cache)),
    embedder: new MockEmbeddingModelV4({
      provider: 'stand-in',
      modelId: 'one-direction',
      doEmbed: async ({ values }) => ({
        embeddings: values.map(() =>
          Array.from({ length: 1024 }, (_, index) => (index === 0 ? 1 : 0)),
        ),
        warnings: [],
      }),
    }),
  });
}

/**
 * Calls `joined` when a caller in this process joins a flight that another
 * caller leads. The coordinator of `@zukhruf/single-flight` answers such a
 * caller with the message `joined`, read here on the caller's socket. When the
 * package names that message in another way, `joined` is never called.
 */
export function watchJoins(joined: () => void): Disposable {
  const watch = (message: unknown) => {
    const { socket } = z
      .object({ socket: z.instanceof(Socket) })
      .parse(message);
    socket.on('data', (data) => {
      if (data.toString().includes('"op":"joined"')) joined();
    });
  };
  subscribe('net.client.socket', watch);
  return {
    [Symbol.dispose]: () => void unsubscribe('net.client.socket', watch),
  };
}
