import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { TemporaryFiles } from '@zukhruf/fs';

import { itemResult, nextResult } from '../testing/cli-results.ts';

const CLI = fileURLToPath(new URL('../cli.ts', import.meta.url));

// The CLI reads the note itself, so this file has no run through the server.
function agentBacklog(home: string, cwd: string, args: string[]) {
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    ['--no-warnings', CLI, ...args],
    {
      cwd,
      env: {
        ...process.env,
        HOME: home,
        AGENT_BACKLOG_URL: undefined,
        CLAUDE_CODE_SESSION_ID: undefined,
        OPENROUTER_API_KEY: undefined,
      },
      encoding: 'utf8',
    },
  );
  assert.equal(status, 0, stderr);
  return itemResult.parse(JSON.parse(stdout));
}

test('items complete advises a link for a description that says its item ended in another, and for no denial, mention, note about another item, possessive or note that names the item itself', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-cli-',
  );
  const root = folder.path;
  const beta = join(root, 'beta');
  await mkdir(beta);
  execFileSync('git', ['init', '--quiet'], { cwd: beta });
  const create = (title: string, description: string) =>
    agentBacklog(root, beta, [
      ...['items', 'create', '--title', title, '--description', description],
      ...['--kind', 'debt', '--work-type', 'internal', '--json'],
    ]).item.id;
  const stays = create('the original', 'The work.');
  const advised = [
    `The plan.\n2026-12-10 DONE as a duplicate of #${stays}: the empty row.`,
    `Dup of #${stays}.`,
    `Same as #${stays}, seen again.`,
    `The same as #${stays}, seen again.`,
    `A slow link; superseded by #${stays} step 2.`,
    `Replaced by #${stays}.`,
    `DONE 2026-12-10, subsumed by #${stays}.`,
    `Closed: covered by #${stays} step 3.`,
    `Merged into #${stays} (2026-12-16): the screen is one.`,
    `Closed, folded into #${stays} as Ezz ruled.`,
    `(2026-12-16) Subsumed into #${stays}.`,
    `Subsumed in #${stays}.`,
    `Closed as covered in #${stays}.`,
    `CLOSED 2026-12-25 02:23 (session x; second read: ~/a/review.md): Duplicate of #${stays}.`,
    `Closed (duplicate of #${stays}).`,
  ];
  // Each item is filed after the one before it, so its ID is known here.
  const itself = stays + advised.length + 1;
  const quiet = [
    `Duplicate of #${itself}.`,
    `Related: #${stays}, #${stays + 1}.`,
    `That protocol is not the same as #${stays}.`,
    `CLOSED 2026-12-18, not folded into #${stays}.`,
    `#${stays + 1} closed as a duplicate of #${stays}.`,
    `Closed by #${stays + 1}, which was merged into #${stays}.`,
    `Duplicate of #${stays}'s first rule.`,
  ];

  const advice = [...advised, ...quiet].map((description) => {
    const id = create('ends', description);
    const { item, next } = agentBacklog(root, beta, [
      ...['items', 'complete', String(id), '--json'],
    ]);
    return { description, status: item.status, next, id };
  });

  assert.equal(advice[advised.length]?.id, itself);
  const linkCommands = (id: number) =>
    ['--duplicate-of', '--merged-into'].map(
      (option) => `agent-backlog items complete ${id} ${option} ${stays}`,
    );
  assert.deepEqual(
    advice.map(({ description, status, next }) => ({
      description,
      status,
      commands: nextResult.parse(next).map(({ command }) => command),
    })),
    advice.map(({ description, id }) => ({
      description,
      status: 'done',
      commands: [
        ...(advised.includes(description) ? linkCommands(id) : []),
        `agent-backlog items inspect ${id}`,
      ],
    })),
  );
});
