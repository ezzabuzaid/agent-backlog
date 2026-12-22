import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import { BacklogRepository } from '@agent-backlog/backlog-store';

import { runRefresh } from './run-refresh.ts';

/**
 * Files each item in the backlog store of the home folder `home`, ids from 1 in
 * order, removes the items of `removed`, and runs the `refresh` script there on
 * that backlog and no transcripts.
 */
export async function runRefreshOnItems(
  home: string,
  items: readonly { readonly title: string; readonly description: string }[],
  removed: readonly number[] = [],
): Promise<void> {
  await mkdir(join(home, '.claude', 'projects'), { recursive: true });
  const store = new BacklogRepository(join(home, '.agent-backlog'));
  try {
    for (const item of items)
      store.create(
        {
          name: 'agent-backlog',
          gitCommonDirectory: '/work/agent-backlog/.git',
        },
        { ...item, kind: 'feature', workType: 'change' },
      );
    for (const id of removed) store.remove(id);
  } finally {
    store.close();
  }
  await runRefresh(home);
}
