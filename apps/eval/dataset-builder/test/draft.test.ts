import assert from 'node:assert/strict';
import { access, mkdir } from 'node:fs/promises';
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
      'src/gold/search/card.md': '# The searches\n',
      'src/gold/duplicates/card.md': '# The duplicates\n',
      'src/gold/duplicate-judge/card.md': '# The pairs\n',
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
    for (const id of [3, 4, 5, 6]) store.complete(id);
  } finally {
    store.close();
  }
  const run = (script: string) =>
    new Command(
      process.execPath,
      [
        '--conditions=@agent-backlog/source',
        join(import.meta.dirname, '../src', script),
      ],
      { cwd: home.path, env: { HOME: home.path }, clock: globalThis },
    ).run();
  const refresh = await run('refresh.ts');
  assert.equal(refresh.exitCode, 0, refresh.output);

  const draft = await run('draft.ts');

  assert.equal(draft.exitCode, 1, draft.output);
  assert.match(
    draft.stderr,
    /^agent-backlog-search: .*releases\/agent-backlog-search/m,
  );
  assert.equal(
    draft.stdout,
    [
      'agent-backlog-duplicates duplicate dev: 1 queries',
      'agent-backlog-duplicates duplicate test: 2 queries',
      'agent-backlog-duplicates merged-later dev: 0 queries',
      'agent-backlog-duplicates merged-later test: 0 queries',
      'agent-backlog-duplicates query-on-two-sides (error): 0 failing',
      'agent-backlog-duplicates missing-or-doubled-row (error): 0 failing',
      'agent-backlog-duplicates published-copy-changed (error): 0 failing',
      'agent-backlog-duplicates near-duplicates-on-two-sides (warn): 0 failing',
      'agent-backlog-duplicates gold_duplicates_merged_later_queries answer_not_earlier: 1 left out',
      'agent-backlog-duplicates: output/agent-backlog-duplicates',
      'agent-backlog-duplicate-judge built dev: 0 queries',
      'agent-backlog-duplicate-judge built test: 0 queries',
      'agent-backlog-duplicate-judge recorded dev: 1 queries',
      'agent-backlog-duplicate-judge recorded test: 2 queries',
      'agent-backlog-duplicate-judge query-on-two-sides (error): 0 failing',
      'agent-backlog-duplicate-judge missing-or-doubled-row (error): 0 failing',
      'agent-backlog-duplicate-judge published-copy-changed (error): 0 failing',
      'agent-backlog-duplicate-judge near-duplicates-on-two-sides (warn): 0 failing',
      'agent-backlog-duplicate-judge: output/agent-backlog-duplicate-judge',
      '',
    ].join('\n'),
  );

  await access(join(home.path, 'output/agent-backlog-duplicates/README.md'));
  await assert.rejects(access(join(home.path, 'output/agent-backlog-search')), {
    code: 'ENOENT',
  });

  // With its releases folder it is refused for its content: no session searched.
  await mkdir(join(home.path, 'releases/agent-backlog-search'));

  const draftOfNoSearch = await run('draft.ts');

  assert.equal(draftOfNoSearch.exitCode, 1, draftOfNoSearch.output);
  assert.match(
    draftOfNoSearch.stderr,
    /^agent-backlog-search: The release \d{4}-\d{2}-\d{2} is not a Hugging Face dataset: \[ \{ kind: 'no-data-files', config: 'default' \} \]$/m,
  );
  assert.equal(draftOfNoSearch.stdout, draft.stdout);
  await assert.rejects(access(join(home.path, 'output/agent-backlog-search')), {
    code: 'ENOENT',
  });
});
