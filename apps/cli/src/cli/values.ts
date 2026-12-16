import {
  BACKLOG_KINDS,
  type BacklogKind,
  type BacklogStatus,
  WORK_TYPES,
  type WorkType,
  isBacklogKind,
  isBacklogStatus,
  isWorkType,
} from '@agent-backlog/backlog';

import { invalidArguments } from './errors.ts';

// The parsers of operand and option values: each gives the typed value or
// fails with invalid_arguments before the command does any work.

export function parseKind(value: string): BacklogKind {
  if (!isBacklogKind(value)) {
    throw invalidArguments(
      `Unknown kind "${value}". Valid kinds: ${BACKLOG_KINDS.join(', ')}.`,
      '--kind',
    );
  }
  return value;
}

export function parseWorkType(value: string): WorkType {
  if (!isWorkType(value)) {
    throw invalidArguments(
      `Unknown work type "${value}". Valid work types: ${WORK_TYPES.join(', ')}.`,
      '--work-type',
    );
  }
  return value;
}

export function parseStatus(value: string): BacklogStatus {
  if (!isBacklogStatus(value)) {
    throw invalidArguments(
      `Unknown status "${value}". Valid statuses: open, done.`,
      '--status',
    );
  }
  return value;
}

export function parseItemId(value: string): number {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw invalidArguments('A positive backlog item ID is required.', '<id>');
  }
  return id;
}

export function parseConditionId(value: string): number {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw invalidArguments(
      'A positive condition ID is required.',
      '<condition-id>',
    );
  }
  return id;
}

export function parseIds(value: string): number[] {
  return value.split(',').map((part) => {
    const id = Number(part.trim());
    if (!part.trim() || !Number.isSafeInteger(id) || id <= 0) {
      throw invalidArguments(
        `--ids takes positive item ids separated by commas; got "${value}".`,
        '--ids',
      );
    }
    return id;
  });
}

export function parseLimit(value: string): number {
  const limit = Number(value);
  if (!Number.isSafeInteger(limit) || limit <= 0) {
    throw invalidArguments(
      `--limit takes a positive whole number; got "${value}".`,
      '--limit',
    );
  }
  return limit;
}

/** The port of --port: a whole number from 0, any free port, to 65535. */
export function parsePort(value: string): number {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65_535 || !value.trim()) {
    throw invalidArguments(
      `--port takes a port from 0 to 65535; got "${value}".`,
      '--port',
    );
  }
  return port;
}

/** The values of a repeatable option, in the order given. */
export function collect(value: string, previous: readonly string[]): string[] {
  return [...previous, value];
}
