import { fileURLToPath } from 'node:url';

import { Command, type Environment } from '@zukhruf/process';

const CLI = fileURLToPath(new URL('../cli.ts', import.meta.url));
const URL_LINE = /http:\/\/\S+/;

/**
 * Starts `agent-backlog serve` over the database of the HOME in `env`, on a
 * free port. The caller owns the process and stops it. A server that ends
 * before it prints its URL rejects with its stderr.
 */
export async function startServer(env: Environment) {
  const server = await new Command(
    process.execPath,
    ['--no-warnings', CLI, 'serve', '--port', '0'],
    { env, clock: globalThis },
  ).start({ stdin: 'ignore', ready: { line: URL_LINE } });
  for await (const line of server.lines()) {
    const origin = URL_LINE.exec(line)?.[0];
    if (origin !== undefined) return { origin, process: server };
  }
  throw new Error(`agent-backlog serve printed no URL: ${server.stderrTail()}`);
}
