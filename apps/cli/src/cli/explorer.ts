import * as clack from '@clack/prompts';

import type { Backlog, BacklogItem } from '@agent-backlog/backlog';

import { printItem } from './presentation.ts';

const EXIT_ID = 0;

export async function exploreBacklog(
  repository: Backlog,
  matching: () => Promise<BacklogItem[]>,
): Promise<void> {
  let items = await matching();
  while (items.length > 0) {
    const selectedId = await selectItem(items);
    if (selectedId === null || selectedId === EXIT_ID) return;

    const item = await repository.get(selectedId);
    await printItem(item, repository);

    const action = await selectAction(item);
    if (action === 'exit' || action === null) return;
    if (action === 'toggle') {
      if (item.status === 'open') await repository.complete(item.id);
      else await repository.reopen(item.id);
    }
    items = await matching();
  }
  clack.log.info('No backlog items match these filters.');
}

async function selectItem(items: BacklogItem[]): Promise<number | null> {
  const selected = await clack.autocomplete<number>({
    message: 'Search all agent backlogs',
    placeholder: 'Type a title, repository, kind, or source',
    maxItems: 12,
    options: [
      ...items.map((item) => ({
        value: item.id,
        label: `#${item.id} ${item.title}`,
        hint: `${item.repositoryName} · ${item.kind} · ${item.workType} · ${item.status}`,
      })),
      { value: EXIT_ID, label: 'Exit explorer' },
    ],
  });

  return clack.isCancel(selected) ? null : selected;
}

async function selectAction(
  item: BacklogItem,
): Promise<'back' | 'exit' | 'toggle' | null> {
  const action = await clack.select<'back' | 'exit' | 'toggle'>({
    message: 'What next?',
    options: [
      { value: 'back', label: 'Back to all items' },
      {
        value: 'toggle',
        label: item.status === 'open' ? 'Mark done' : 'Reopen',
      },
      { value: 'exit', label: 'Exit explorer' },
    ],
  });

  return clack.isCancel(action) ? null : action;
}
