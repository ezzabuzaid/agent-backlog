import { fileURLToPath } from 'node:url';

import { Command, type Environment, type Process } from '@zukhruf/process';

const CLI = fileURLToPath(new URL('../cli.ts', import.meta.url));

/**
 * Starts `agent-backlog serve` over the database of the HOME in `env`, on a
 * free port. The caller owns the process and stops it. A server that ends
 * before it prints its URL rejects with its stderr.
 */
export async function startServer(
  env: Environment,
): Promise<{ origin: string; process: Process<'ignore', 'pipe', 'pipe'> }> {
  const server = await new Command(
    process.execPath,
    ['--no-warnings', CLI, 'serve', '--port', '0'],
    { env, clock: globalThis },
  ).start({ stdin: 'ignore', ready: { line: /^http:/ } });
  return { origin: server.readyLine, process: server };
}
