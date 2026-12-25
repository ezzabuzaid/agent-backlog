import { Connection, Copy } from '@eltjs/elt';
import { SQLiteSource } from '@eltjs/source-sqlite-database/sqlite-source';

import { getBacklogDatabasePath } from '@agent-backlog/backlog-store';

import { destination } from '../destination.ts';

export const backlogItems = destination.table('backlog_items');
export const completedInto = destination.table('completed_into');
export const filedItems = destination.table('filed_items');
export const repositories = destination.table('repositories');

export default new Connection({
  name: 'agent-backlog',
  source: new SQLiteSource({
    path: getBacklogDatabasePath(),
    name: 'agent-backlog',
  }),
  destination,
  steps: [
    new Copy({ name: 'backlog_items' }, backlogItems, {
      id: 'backlog_items',
      syncMode: 'incremental',
      destinationSyncMode: 'append_dedup',
    }),
    new Copy({ name: 'completed_into' }, completedInto, {
      id: 'completed_into',
      syncMode: 'incremental',
      destinationSyncMode: 'append_dedup',
    }),
    new Copy({ name: 'filed_items' }, filedItems, {
      id: 'filed_items',
      syncMode: 'incremental',
      destinationSyncMode: 'append_dedup',
    }),
    // The table has no key, so it can only be read in full.
    new Copy({ name: 'item_events' }, destination.table('item_events'), {
      id: 'item_events',
      syncMode: 'full_refresh',
      destinationSyncMode: 'overwrite',
    }),
    new Copy(
      { name: 'backlog_item_tombstones' },
      destination.table('backlog_item_tombstones'),
      {
        id: 'backlog_item_tombstones',
        syncMode: 'incremental',
        destinationSyncMode: 'append_dedup',
      },
    ),
    new Copy({ name: 'repositories' }, repositories, {
      id: 'repositories',
      syncMode: 'incremental',
      destinationSyncMode: 'append_dedup',
    }),
  ],
});
