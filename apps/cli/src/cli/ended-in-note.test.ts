import assert from 'node:assert/strict';
import { test } from 'node:test';

import { itemResult, nextResult } from '../testing/cli-results.ts';
import { TestedCli } from '../testing/tested-cli.ts';

// The CLI reads the note itself, so this file has no run through the server.
const CLI = new TestedCli(import.meta.url);

test('items complete advises a link for a description that says its item ended in another, and for no denial, mention, note about another item, possessive or note that names the item itself', async (t) => {
  await using home = await CLI.home(t.signal);
  const beta = await home.gitRepository('beta');
  const run = async (...args: string[]) => {
    const ended = await home.agentBacklog(beta, [...args, '--json']);
    assert.equal(ended.status, 0, ended.stderr);
    return itemResult.parse(ended.json());
  };
  const create = async (title: string, description: string) => {
    const { item } = await run(
      ...['items', 'create', '--title', title, '--description', description],
      ...['--kind', 'debt', '--work-type', 'internal'],
    );
    return item.id;
  };
  const stays = await create('the original', 'The work.');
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
    `Closed (not urgent; Duplicate of #${stays}; see review.md)`,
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
    `Closed by the sibling (#${stays + 1}), which was merged into #${stays}.`,
    `Closed, and (not as first written) a duplicate of #${stays}.`,
    `Duplicate of #${stays}'s first rule.`,
  ];

  const advice = await Array.fromAsync(
    [...advised, ...quiet],
    async (description) => {
      const id = await create('ends', description);
      const { item, next } = await run('items', 'complete', String(id));
      return { description, status: item.status, next, id };
    },
  );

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
