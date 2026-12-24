import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { access, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { TemporaryFiles } from '@zukhruf/fs';

const CLI = fileURLToPath(new URL('../cli.ts', import.meta.url));

// HOME points the CLI at a backlog database inside the test's own folder;
// with `url`, each command runs on the server there. No child gets the
// OPENROUTER_API_KEY of the machine, so no test makes a paid call.
function agentBacklog(home: string, cwd: string, args: string[], url: string) {
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    ['--no-warnings', CLI, ...args],
    {
      cwd,
      env: {
        ...process.env,
        HOME: home,
        AGENT_BACKLOG_URL: url,
        OPENROUTER_API_KEY: undefined,
      },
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

/**
 * An origin where nothing listens and no test can start a server: binding
 * port 0 never hands out port 1, and no test binds it. A port freed by one
 * test can be taken by another test's server in the parallel suite.
 */
const SILENT_ORIGIN = 'http://127.0.0.1:1';

test('a command with AGENT_BACKLOG_URL where no server answers fails with one network_error line, and opens no local database', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-serve-',
  );
  const home = folder.path;
  const alpha = await gitRepository(home, 'alpha');

  const listed = agentBacklog(
    home,
    alpha,
    ['items', 'list', '--json'],
    SILENT_ORIGIN,
  );

  assert.deepEqual(listed, {
    status: 1,
    stdout: '',
    stderr: `${JSON.stringify({
      status: 'error',
      reason: 'network_error',
      message: `agent-backlog server at ${SILENT_ORIGIN} does not answer`,
      data: {},
      next: [{ command: 'agent-backlog doctor', argv: ['doctor'] }],
    })}\n`,
  });
  await assert.rejects(access(join(home, '.agent-backlog')), {
    code: 'ENOENT',
  });
});

test('serve prints its URL on stdout and Ready on it on stderr, answers the commands there, and stops on SIGTERM', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-serve-',
  );
  const home = folder.path;
  const alpha = await gitRepository(home, 'alpha');
  const server = spawn(
    process.execPath,
    ['--no-warnings', CLI, 'serve', '--port', '0'],
    {
      env: {
        ...process.env,
        HOME: home,
        AGENT_BACKLOG_URL: undefined,
        OPENROUTER_API_KEY: undefined,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  try {
    let line = '';
    for await (const first of createInterface({ input: server.stdout })) {
      line = first;
      break;
    }
    let ready = '';
    for await (const first of createInterface({ input: server.stderr })) {
      ready = first;
      break;
    }
    const [origin = ''] = /^http:\/\/127\.0\.0\.1:\d+$/.exec(line) ?? [];
    assert.notEqual(origin, '', `serve printed "${line}"`);
    assert.equal(ready, `Ready on ${origin}`);
    const added = agentBacklog(
      home,
      alpha,
      [
        'items',
        'create',
        '--title',
        'served',
        '--kind',
        'feature',
        '--work-type',
        'change',
        '--json',
      ],
      origin,
    );
    assert.equal(added.status, 0, added.stderr);

    const exited: Promise<unknown[]> = once(server, 'exit');
    server.kill('SIGTERM');
    const [code, signal] = await exited;

    assert.deepEqual({ code, signal }, { code: null, signal: 'SIGTERM' });
  } finally {
    server.kill('SIGKILL');
  }
});
