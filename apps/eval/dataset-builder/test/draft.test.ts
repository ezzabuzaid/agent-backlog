import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { access, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

import { TemporaryFiles } from '@zukhruf/fs';

import { BacklogRepository } from '@agent-backlog/backlog-store';

test('a dataset that is refused is not written and the run exits 1 with the reason, and the other one is written, with its queries, the reasons of those left out and its folder printed', async () => {
  // No releases folder of agent-backlog-search, so its build is refused.
  await using home = await new TemporaryFiles().directory('draft-', {
    files: {
      'releases/agent-backlog-duplicates/.gitkeep': '',
      'src/gold/search/card.md': '# The searches\n',
      'src/gold/duplicates/card.md': '# The duplicates\n',
    },
  });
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
  } finally {
    store.close();
  }
  const run = (script: string) =>
    promisify(execFile)(
      process.execPath,
      [
        '--conditions=@agent-backlog/source',
        join(import.meta.dirname, '../src', script),
      ],
      { cwd: home.path, env: { HOME: home.path } },
    );
  await run('refresh.ts');

  await assert.rejects(run('draft.ts'), {
    code: 1,
    stderr: /^agent-backlog-search: .*releases\/agent-backlog-search/m,
    stdout: [
      'agent-backlog-duplicates duplicate dev: 1 queries',
      'agent-backlog-duplicates duplicate test: 2 queries',
      'agent-backlog-duplicates query-on-two-sides (error): 0 failing',
      'agent-backlog-duplicates missing-or-doubled-row (error): 0 failing',
      'agent-backlog-duplicates published-copy-changed (error): 0 failing',
      'agent-backlog-duplicates near-duplicates-on-two-sides (warn): 0 failing',
      'agent-backlog-duplicates gold_duplicates_queries answer_not_earlier: 1 left out',
      'agent-backlog-duplicates: output/agent-backlog-duplicates',
      '',
    ].join('\n'),
  });

  await access(join(home.path, 'output/agent-backlog-duplicates/README.md'));
  await assert.rejects(access(join(home.path, 'output/agent-backlog-search')), {
    code: 'ENOENT',
  });
});
