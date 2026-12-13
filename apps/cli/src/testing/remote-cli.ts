// Runs one agent-backlog command through `agent-backlog serve`, as a CLI test
// runs the CLI: it starts the server over the database of HOME on a free
// port, runs the command with AGENT_BACKLOG_URL on that server, stops the
// server with SIGTERM, and ends as the command ended.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../cli.ts', import.meta.url));

const server = spawn(
  process.execPath,
  ['--no-warnings', CLI, 'serve', '--port', '0'],
  { stdio: ['ignore', 'pipe', 'pipe'] },
);
let serverErrors = '';
server.stderr.setEncoding('utf8').on('data', (chunk: string) => {
  serverErrors += chunk;
});
// The first line names the URL; a server that fails ends its output first.
let url: string | undefined;
for await (const line of createInterface({ input: server.stdout })) {
  url = /http:\/\/\S+/.exec(line)?.[0];
  break;
}
if (url === undefined) {
  throw new Error(`agent-backlog serve printed no URL: ${serverErrors}`);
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

server.kill('SIGTERM');
const [, serverSignal] = await once(server, 'exit');
if (serverSignal !== 'SIGTERM') {
  throw new Error(
    `agent-backlog serve did not stop by SIGTERM: ${serverErrors}`,
  );
}

if (signal === null) process.exitCode = code ?? 1;
else process.kill(process.pid, signal);
