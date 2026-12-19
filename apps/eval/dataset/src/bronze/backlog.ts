import { homedir } from 'node:os';
import { join } from 'node:path';

import {
  IterableSource,
  type Properties,
  type SchemaRecord,
  validateRecords,
} from '@eltjs/elt';
import { open } from '@zukhruf/sqlite-open';

// The one file of the backlog CLI on this machine, as Backlog.local of
// src/sources/backlog.ts opens it; @agent-backlog/backlog-store owns the path
// (getBacklogDirectory), but eval-dataset does not depend on it.
export const backlogPath = join(homedir(), '.agent-backlog', 'backlog.sqlite');

const identity = 'agent-backlog';

const itemProperties = {
  id: {
    type: 'integer',
    description:
      'The item’s id; the store never gives it to a later item (AUTOINCREMENT).',
  },
  repository_id: {
    type: 'integer',
    description: 'The repository of the item, by its id in the store.',
  },
  title: { type: 'string', description: 'The item’s title.' },
  description: {
    type: 'string',
    description: 'The item’s description; empty when it has none.',
  },
  kind: {
    type: 'string',
    description: 'feature, defect, risk or debt.',
  },
  work_type: {
    type: 'string',
    description: 'business, internal, change or unplanned.',
  },
  source: {
    type: ['string', 'null'],
    description: 'Where the item came from; null when no one recorded it.',
  },
  created_at_ms: {
    type: 'integer',
    description: 'When the item was added, in Unix milliseconds.',
  },
  updated_at_ms: {
    type: 'integer',
    description: 'When this version was written, in Unix milliseconds.',
  },
  completed_at_ms: {
    type: ['integer', 'null'],
    description:
      'When the item was done, in Unix milliseconds; null while it is open.',
  },
  status: {
    type: 'string',
    description: 'open or done, as the store derives it from completed_at_ms.',
  },
  version: {
    type: 'integer',
    description:
      'The store’s counter value of this write: each add, edit and status change takes the next one.',
  },
} as const;

const eventProperties = {
  item_id: {
    type: 'integer',
    description: 'The item the session wrote; it can be removed since.',
  },
  session: {
    type: 'string',
    description: 'The Claude Code session id that wrote it.',
  },
  action: {
    type: 'string',
    description:
      'add, update, wait, met, ask, decide, done, reopen, remove or remove-condition.',
  },
  at_ms: {
    type: 'integer',
    description: 'When the session wrote it, in Unix milliseconds.',
  },
} as const;

const tombstoneProperties = {
  item_id: { type: 'integer', description: 'The removed item’s id.' },
  version: {
    type: 'integer',
    description: 'The store’s counter value of the removal.',
  },
} as const;

/**
 * Reads the backlog store at `path` read-only. No stream declares deletions,
 * so a version, event or tombstone the store no longer holds keeps its row.
 */
export function backlogSource(path: string) {
  return new IterableSource({
    identity,
    streams: {
      backlog_items: {
        description:
          'Every version of each backlog item seen by a copy. An edit gives the item the store’s next version, so it adds a row and the earlier ones stay.',
        jsonSchema: {
          type: 'object',
          description: 'One version of a backlog item.',
          properties: itemProperties,
          required: Object.keys(itemProperties),
        },
        primaryKey: ['id', 'version'],
        snapshot: () =>
          rows(
            path,
            'backlog_items',
            itemProperties,
            `SELECT ${Object.keys(itemProperties).join(', ')}
             FROM backlog_items ORDER BY id`,
          ),
      },
      item_events: {
        description:
          'Each write of an item by a Claude Code session; the store keeps no text of the change.',
        jsonSchema: {
          type: 'object',
          description: 'One write of an item by a session.',
          properties: eventProperties,
          required: Object.keys(eventProperties),
        },
        primaryKey: ['item_id', 'at_ms', 'action', 'session'],
        snapshot: () =>
          rows(
            path,
            'item_events',
            eventProperties,
            `SELECT item_id, session, action, at_ms
             FROM item_events ORDER BY at_ms, rowid`,
          ),
      },
      item_tombstones: {
        description: 'Each item the store removed, at the version of removal.',
        jsonSchema: {
          type: 'object',
          description: 'One removed item.',
          properties: tombstoneProperties,
          required: Object.keys(tombstoneProperties),
        },
        primaryKey: ['item_id'],
        snapshot: () =>
          rows(
            path,
            'item_tombstones',
            tombstoneProperties,
            `SELECT item_id, version
             FROM backlog_item_tombstones ORDER BY item_id`,
          ),
      },
    },
  });
}

function* rows<P extends Properties>(
  path: string,
  name: string,
  properties: P,
  sql: string,
): Generator<SchemaRecord<P>> {
  using database = open(path, { readOnly: true });
  for (const row of database.prepare(sql).iterate())
    yield* validateRecords(
      { name, jsonSchema: { properties } },
      [row],
      identity,
    );
}
