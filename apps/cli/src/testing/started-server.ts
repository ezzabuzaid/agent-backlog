import { fileURLToPath } from 'node:url';

import { Command, type Environment, type Process } from '@zukhruf/process';

const CLI = fileURLToPath(new URL('../cli.ts', import.meta.url));

/**
 * Starts `agent-backlog serve` over the database of the HOME in `env`, on a
 * free port. The caller owns the process and stops it. A server that ends
 * before it prints its URL rejects with its stderr. An abort of `signal` stops
 * the server.
 */
export async function startServer(
  env: Environment,
  signal?: AbortSignal,
): Promise<{ origin: string; process: Process<'ignore', 'pipe', 'pipe'> }> {
  const server = await new Command(
    process.execPath,
    ['--no-warnings', CLI, 'serve', '--port', '0'],
    // A stop waits for the server's own end. With the default grace of five
    // seconds a crowded machine kills it first, and its caller sees SIGKILL
    // where the server would have ended by SIGTERM.
    { env, clock: globalThis, grace: 3_600_000 },
  ).start({ stdin: 'ignore', signal, ready: { line: /^http:/ } });
  return { origin: server.readyLine, process: server };
}
