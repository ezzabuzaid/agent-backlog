import { once } from 'node:events';

import { TcpEndpoint } from '@zukhruf/net';
import { HttpServer } from '@zukhruf/net/http';
import { Shutdown } from '@zukhruf/shutdown';

import { serveBacklog } from '@agent-backlog/backlog-remote';
import {
  BacklogRepository,
  getBacklogDirectory,
} from '@agent-backlog/backlog-store';

import { LocalSearch } from './local-search.ts';

/** The port of `serve` without --port: the port of the devbox service. */
export const DEFAULT_PORT = 47_801;
/**
 * How long a stop waits for the operations in flight: an operation is one
 * SQLite transaction, or a search pass that embeds new items.
 */
const STOP_GRACE_MS = 10_000;

/**
 * Serves the local database and its search index on 127.0.0.1 until SIGTERM,
 * SIGINT or SIGHUP: then it answers the operations in flight, closes the
 * server and the database, and ends by that signal (@zukhruf/shutdown).
 */
export async function serve(port: number): Promise<void> {
  using shutdown = new Shutdown();
  const directory = getBacklogDirectory();
  using stack = new DisposableStack();
  const store = stack.adopt(new BacklogRepository(directory), (opened) => {
    opened.close();
  });
  await using serving = await new HttpServer(
    serveBacklog(store, new LocalSearch(directory, store)),
  ).serve(new TcpEndpoint({ port }));
  process.stdout.write(`agent-backlog serves ${serving.origin}\n`);
  // A signal that came while the server started emits no 'abort' again
  // (@zukhruf/shutdown README).
  if (!shutdown.signal.aborted) await once(shutdown.signal, 'abort');
  const grace = AbortSignal.timeout(STOP_GRACE_MS);
  try {
    await serving.shutdown(grace);
  } catch (error) {
    // At the end of the grace the serving closed the rest of the sockets.
    if (error !== grace.reason) throw error;
  }
}

/** The port of --port: a whole number from 0, any free port, to 65535. */
export function resolvePort(value?: string): number {
  if (value === undefined) return DEFAULT_PORT;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65_535 || !value.trim()) {
    throw new Error(`--port takes a port from 0 to 65535; got "${value}".`);
  }
  return port;
}
