import assert from 'node:assert/strict';
import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';

import { TemporaryFiles } from '@zukhruf/fs';

import { BacklogRepository } from '@agent-backlog/backlog-store';

const CLI = fileURLToPath(new URL('../cli.ts', import.meta.url));

// explore runs only at a terminal, so Python's pty module gives it one, wide
// enough that no line wraps.
const AT_A_TERMINAL = [
  '-c',
  'import pty, sys; sys.exit(pty.spawn(sys.argv[1:]) >> 8)',
  'sh',
  '-c',
  'stty cols 200 rows 50; exec "$@"',
  'sh',
];

const DOWN = '\u001B[B';
const ENTER = '\r';
const CTRL_C = '\u0003';

/** Runs explore as a person at a terminal, on the backlog of `home`. */
function explore(home: string) {
  const unset = new Set([
    'AGENT_BACKLOG_URL',
    'AI_AGENT',
    'CI',
    'CLAUDECODE',
    'CLAUDE_CODE_ENTRYPOINT',
    'CLAUDE_CODE_SESSION_ID',
    'OPENROUTER_API_KEY',
  ]);
  const env = Object.entries(process.env).filter(([name]) => !unset.has(name));
  const terminal = spawn(
    'python3',
    [
      ...AT_A_TERMINAL,
      ...[process.execPath, '--no-warnings', CLI, 'explore', '--no-color'],
    ],
    { env: { ...Object.fromEntries(env), HOME: home, TERM: 'xterm' } },
  );
  terminal.stdout.setEncoding('utf8');
  return terminal;
}

/**
 * Sends the keys, and answers what the terminal showed after them up to
 * `text`. It rejects when explore ends or `signal` aborts before that.
 */
async function press(
  terminal: ChildProcessWithoutNullStreams,
  keys: string,
  text: string,
  signal: AbortSignal,
): Promise<string> {
  let shown = '';
  const seen = Promise.withResolvers<string>();
  const read = (chunk: string) => {
    shown += chunk;
    const plain = stripVTControlCharacters(shown);
    if (plain.includes(text)) seen.resolve(plain);
  };
  const fail = () => {
    seen.reject(new Error(`explore did not show "${text}": ${shown}`));
  };
  terminal.stdout.on('data', read);
  terminal.once('close', fail);
  signal.addEventListener('abort', fail);
  try {
    terminal.stdin.write(keys);
    return await seen.promise;
  } finally {
    terminal.stdout.off('data', read);
    terminal.off('close', fail);
    signal.removeEventListener('abort', fail);
  }
}

test('explore shows the item that an item was completed into, reopens that item without its link, and marks another done', async (t) => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-explorer-',
  );
  const home = folder.path;
  const store = new BacklogRepository(join(home, '.agent-backlog'));
  try {
    const [stays = 0, ended = 0] = ['the original', 'filed twice'].map(
      (title) =>
        store.create(
          { name: 'beta', gitCommonDirectory: '/beta/.git' },
          { title, kind: 'debt', workType: 'internal' },
        ).id,
    );
    store.complete(ended, { kind: 'duplicate', itemId: stays });
    const terminal = explore(home);
    let shown = '';
    terminal.stdout.on('data', (chunk: string) => {
      shown += chunk;
    });
    // The report of a test that reached its time limit has no error of the wait.
    const report = () => {
      t.diagnostic(`explore showed: ${stripVTControlCharacters(shown)}`);
    };
    t.signal.addEventListener('abort', report);
    try {
      const send = async (keys: string, text: string) =>
        await press(terminal, keys, text, t.signal);

      await send('', 'Search all agent backlogs');
      const box = await send(`filed twice${ENTER}`, 'What next?');
      await send(DOWN + ENTER, 'Search all agent backlogs');
      await send(`the original${ENTER}`, 'What next?');
      await send(DOWN + ENTER, 'Search all agent backlogs');
      const exited: Promise<unknown[]> = once(terminal, 'exit', {
        signal: t.signal,
      });
      terminal.stdin.write(CTRL_C);

      assert.deepEqual(await exited, [0, null]);
      assert.match(
        box,
        new RegExp(`Duplicate of #${stays} the original · open`),
      );
      assert.deepEqual(
        [ended, stays].map((id) => {
          const { status, completedInto } = store.get(id);
          return { status, completedInto };
        }),
        [
          { status: 'open', completedInto: undefined },
          { status: 'done', completedInto: undefined },
        ],
      );
    } finally {
      t.signal.removeEventListener('abort', report);
      terminal.kill();
    }
  } finally {
    store.close();
  }
});
