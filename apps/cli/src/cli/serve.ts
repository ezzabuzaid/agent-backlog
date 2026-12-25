import { once } from 'node:events';

import { TcpEndpoint } from '@zukhruf/net';
import { HttpServer } from '@zukhruf/net/http';
import { Shutdown } from '@zukhruf/shutdown';

import { serveBacklog } from '@agent-backlog/backlog-remote';
import {
  BacklogRepository,
  getBacklogDirectory,
} from '@agent-backlog/backlog-store';
import { StoredViews } from '@agent-backlog/readiness';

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
  const directory = getBacklogDirectory();
  // The open can block the event loop while another session upgrades the file.
  // It comes before Shutdown takes the signals, so a signal still ends the
  // process then.
  const opened = new BacklogRepository(directory);
  using shutdown = new Shutdown();
  using stack = new DisposableStack();
  const store = stack.adopt(opened, (backlog) => {
    backlog.close();
  });
  const search = new LocalSearch(directory, store);
  await using serving = await new HttpServer(
    serveBacklog(store, search, new StoredViews(store, search)),
  ).serve(new TcpEndpoint({ port }));
  // stdout gets the URL as a plain value for a program that starts the
  // server; stderr tells a person (vercel.com/design/cli, "Child processes &
  // local servers").
  process.stdout.write(`${serving.origin}\n`);
  process.stderr.write(`Ready on ${serving.origin}\n`);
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
