import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';

import { TestedCli } from '../testing/tested-cli.ts';

const CLI = new TestedCli(import.meta.url);

/**
 * An origin where nothing listens and no test can start a server: binding
 * port 0 never hands out port 1, and no test binds it. A port freed by one
 * test can be taken by another test's server in the parallel suite.
 */
const SILENT_ORIGIN = 'http://127.0.0.1:1';

test('a command with AGENT_BACKLOG_URL where no server answers fails with one network_error line, and opens no local database', async (t) => {
  await using home = await CLI.home(t.signal);
  const alpha = await home.gitRepository('alpha');

  const { status, stdout, stderr } = await home.agentBacklog(
    alpha,
    ['items', 'list', '--json'],
    { AGENT_BACKLOG_URL: SILENT_ORIGIN },
  );

  assert.deepEqual(
    { status, stdout, stderr },
    {
      status: 1,
      stdout: '',
      stderr: `${JSON.stringify({
        status: 'error',
        reason: 'network_error',
        message: `agent-backlog server at ${SILENT_ORIGIN} does not answer`,
        data: {},
        next: [{ command: 'agent-backlog doctor', argv: ['doctor'] }],
      })}\n`,
    },
  );
  await assert.rejects(access(join(home.path, '.agent-backlog')), {
    code: 'ENOENT',
  });
});

test('serve prints its URL on stdout and Ready on it on stderr, answers the commands there, and stops on SIGTERM', async (t) => {
  await using home = await CLI.home(t.signal);
  const alpha = await home.gitRepository('alpha');
  await using server = await home
    .command(home.path, ['serve', '--port', '0'])
    .start({ stdin: 'ignore', stderr: 'stream', signal: t.signal });
  let line = '';
  for await (const first of server.lines()) {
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
  const added = await home.agentBacklog(
    alpha,
    [
      ...['items', 'create', '--title', 'served'],
      ...['--kind', 'feature', '--work-type', 'change', '--json'],
    ],
    { AGENT_BACKLOG_URL: origin },
  );
  assert.equal(added.status, 0, added.stderr);

  server.signal('SIGTERM');
  const { exitCode: code = null, signal } = await server.ended;

  assert.deepEqual({ code, signal }, { code: null, signal: 'SIGTERM' });
});
