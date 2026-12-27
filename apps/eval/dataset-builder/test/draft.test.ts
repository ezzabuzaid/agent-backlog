import assert from 'node:assert/strict';
import { access, mkdir, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { TemporaryFiles } from '@zukhruf/fs';
import { Command } from '@zukhruf/process';

import { BacklogRepository } from '@agent-backlog/backlog-store';

test('a dataset that is refused is not written and the run exits 1 with the reason, and the others are written, each with its queries, the reasons of those left out and its folder printed', async () => {
  // No releases folder of agent-backlog-search, so its build is refused.
  await using home = await new TemporaryFiles().directory('draft-', {
    files: {
      'releases/agent-backlog-duplicates/.gitkeep': '',
      'releases/agent-backlog-duplicate-judge/.gitkeep': '',
    },
  });
  await symlink(join(import.meta.dirname, '../src'), join(home.path, 'src'));
  await mkdir(join(home.path, '.claude/projects'), { recursive: true });
  const store = new BacklogRepository(join(home.path, '.agent-backlog'));
  try {
    for (const item of [
      { title: 'Rank the backlog', description: 'by score' },
      { title: 'Look up an item', description: 'by title' },
      { title: 'Order the results', description: 'duplicate of #1' },
      { title: 'Sort the results', description: 'duplicate of #1' },
      { title: 'Find an item', description: 'duplicate of #2' },
      { title: 'Trim the output', description: 'folded into #7' },
      { title: 'Shorten the output', description: 'one line an item' },
    ])
      store.create(
        {
          name: 'agent-backlog',
          gitCommonDirectory: '/work/agent-backlog/.git',
        },
        { ...item, kind: 'feature', workType: 'change' },
      );
    for (const id of [3, 4, 5, 6]) store.complete(id);
  } finally {
    store.close();
  }
  const run = (...options: readonly string[]) =>
    new Command('capricious-datasets', ['build', ...options], {
      cwd: home.path,
      env: {
        HOME: home.path,
        PATH: process.env.PATH,
        NODE_OPTIONS: '--conditions=@agent-backlog/source',
      },
      clock: globalThis,
    }).run();
  const draft = await run();

  assert.equal(draft.exitCode, 1, draft.output);
  assert.match(
    draft.stderr,
    /^capricious-datasets: agent-backlog-search: .*releases\/agent-backlog-search/m,
  );
  const written = [
    'agent-backlog-duplicate-judge',
    '  built: dev 0, test 0',
    '  recorded: dev 1, test 2',
    '  digest <sha256>',
    '  output/agent-backlog-duplicate-judge',
    'agent-backlog-duplicates',
    '  duplicate: dev 1, test 2',
    '  merged-later: dev 0, test 0',
    '  left out of gold_duplicates_merged_later_queries: answer_not_earlier 1',
    '  digest <sha256>',
    '  output/agent-backlog-duplicates',
    '2 built, 1 failed',
  ];
  const printed = (stdout: string) =>
    stdout
      .replaceAll(/digest [\da-f]{64}$/gm, 'digest <sha256>')
      .split('\n')
      .filter((line) => written.includes(line));
  assert.deepEqual(printed(draft.stdout), written);

  await access(join(home.path, 'output/agent-backlog-duplicates/README.md'));
  await assert.rejects(access(join(home.path, 'output/agent-backlog-search')), {
    code: 'ENOENT',
  });

  // With its releases folder it is refused for its content: no session searched.
  await mkdir(join(home.path, 'releases/agent-backlog-search'));

  const draftOfNoSearch = await run('--no-refresh');

  assert.equal(draftOfNoSearch.exitCode, 1, draftOfNoSearch.output);
  assert.match(
    draftOfNoSearch.stderr,
    /^capricious-datasets: agent-backlog-search: .*README\.md: the config "default" names no data_files, and the search of datasets finds no data file/ms,
  );
  assert.deepEqual(printed(draftOfNoSearch.stdout), written);
  await assert.rejects(access(join(home.path, 'output/agent-backlog-search')), {
    code: 'ENOENT',
  });
});
