import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { access, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { TemporaryFiles } from '@zukhruf/fs';
import { TcpEndpoint } from '@zukhruf/net';
import { HttpServer } from '@zukhruf/net/http';

const CLI = fileURLToPath(new URL('../cli.ts', import.meta.url));

// HOME points the CLI at a backlog database inside the test's own folder;
// with `url`, each command runs on the server there.
function agentBacklog(home: string, cwd: string, args: string[], url: string) {
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    ['--no-warnings', CLI, ...args],
    {
      cwd,
      env: { ...process.env, HOME: home, AGENT_BACKLOG_URL: url },
      encoding: 'utf8',
    },
  );
  return { status, stdout, stderr };
}

async function gitRepository(root: string, name: string) {
  const directory = join(root, name);
  await mkdir(directory);
  execFileSync('git', ['init', '--quiet'], { cwd: directory });
  return directory;
}

/** The origin of a port of 127.0.0.1 where nothing listens any more. */
async function silentOrigin(): Promise<string> {
  await using serving = await new HttpServer(() => {}).serve(new TcpEndpoint());
  return serving.origin;
}

test('a command with AGENT_BACKLOG_URL where no server answers fails with one plain line, and opens no local database', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-serve-',
  );
  const home = folder.path;
  const alpha = await gitRepository(home, 'alpha');
  const origin = await silentOrigin();

  const listed = agentBacklog(home, alpha, ['list', '--json'], origin);

  assert.deepEqual(listed, {
    status: 1,
    stdout: '',
    stderr: `agent-backlog server at ${origin} does not answer\n`,
  });
  await assert.rejects(access(join(home, '.agent-backlog')), {
    code: 'ENOENT',
  });
});

test('serve prints its URL, answers the commands there, and stops on SIGTERM', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-serve-',
  );
  const home = folder.path;
  const alpha = await gitRepository(home, 'alpha');
  const server = spawn(
    process.execPath,
    ['--no-warnings', CLI, 'serve', '--port', '0'],
    {
      env: { ...process.env, HOME: home, AGENT_BACKLOG_URL: undefined },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  try {
    let line = '';
    for await (const first of createInterface({ input: server.stdout })) {
      line = first;
      break;
    }
    const origin = /^agent-backlog serves (http:\/\/127\.0\.0\.1:\d+)$/.exec(
      line,
    )?.[1];
    assert.ok(origin, `serve printed "${line}"`);
    const added = agentBacklog(
      home,
      alpha,
      ['add', 'served', '--kind', 'feature', '--work-type', 'change', '--json'],
      origin,
    );
    assert.equal(added.status, 0, added.stderr);

    const exited = once(server, 'exit');
    server.kill('SIGTERM');
    const [code, signal] = await exited;
    const after = agentBacklog(home, alpha, ['list', '--json'], origin);

    assert.deepEqual({ code, signal }, { code: null, signal: 'SIGTERM' });
    assert.deepEqual(after, {
      status: 1,
      stdout: '',
      stderr: `agent-backlog server at ${origin} does not answer\n`,
    });
  } finally {
    server.kill('SIGKILL');
  }
});
