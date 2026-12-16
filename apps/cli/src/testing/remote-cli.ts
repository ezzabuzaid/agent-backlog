// Runs one agent-backlog command through `agent-backlog serve`, as a CLI test
// runs the CLI: it starts the server over the database of HOME on a free
// port, runs the command with AGENT_BACKLOG_URL on that server, stops the
// server with SIGTERM, and ends as the command ended.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { Command } from '@zukhruf/process';

const CLI = fileURLToPath(new URL('../cli.ts', import.meta.url));

// The first line names the URL; a server that fails ends before it, and the
// start rejects with its stderr.
const URL_LINE = /http:\/\/\S+/;
const server = await new Command(
  process.execPath,
  ['--no-warnings', CLI, 'serve', '--port', '0'],
  { env: process.env, clock: globalThis },
).start({ stdin: 'ignore', ready: { line: URL_LINE } });
let url: string | undefined;
for await (const line of server.lines()) {
  url = URL_LINE.exec(line)?.[0];
  if (url !== undefined) break;
}
if (url === undefined) {
  throw new Error(`agent-backlog serve printed no URL: ${server.stderrTail()}`);
}

// The words of the command go to the CLI unparsed: the CLI parses them.
function runCli(args: readonly string[], serverUrl: string) {
  return spawn(process.execPath, ['--no-warnings', CLI, ...args], {
    stdio: 'inherit',
    env: { ...process.env, AGENT_BACKLOG_URL: serverUrl },
  });
}
const command = runCli(process.argv.slice(2), url);
const ended = Promise.withResolvers<{
  code: number | null;
  signal: NodeJS.Signals | null;
}>();
command.once('exit', (code, signal) => {
  ended.resolve({ code, signal });
});
const { code, signal } = await ended.promise;

const serverEnd = await server.stop();
if (serverEnd.signal !== 'SIGTERM') {
  throw new Error(
    `agent-backlog serve did not stop by SIGTERM: ${server.stderrTail()}`,
  );
}

if (signal === null) process.exitCode = code ?? 1;
else process.kill(process.pid, signal);
