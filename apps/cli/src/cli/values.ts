import {
  BACKLOG_KINDS,
  type BacklogKind,
  type BacklogStatus,
  type ConditionState,
  type Readiness,
  type StoredCondition,
  WORK_TYPES,
  type WorkType,
  isBacklogKind,
  isBacklogStatus,
  isWorkType,
} from '@agent-backlog/backlog';

import { invalidArguments } from './errors.ts';

/** The text without its outer whitespace; none when nothing else is in it. */
export function nonBlank(text: string | undefined): string | undefined {
  const trimmed = text?.trim();
  return trimmed === '' ? undefined : trimmed;
}

function positiveInteger(text: string): number | undefined {
  const number = Number(text);
  return Number.isSafeInteger(number) && number > 0 ? number : undefined;
}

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

// Each key set is checked whole against its union, so a new kind, state or
// readiness fails to compile here until the parser knows it.
const CONDITION_KINDS = {
  'blocked-by': true,
  published: true,
  clean: true,
  until: true,
  decision: true,
} satisfies Record<StoredCondition['kind'], true>;

const CONDITION_STATES = {
  met: true,
  'not-met': true,
  unknown: true,
} satisfies Record<ConditionState, true>;

const READINESSES = {
  ready: true,
  waiting: true,
  unknown: true,
  done: true,
} satisfies Record<Readiness, true>;

function isConditionKind(value: string): value is StoredCondition['kind'] {
  return Object.hasOwn(CONDITION_KINDS, value);
}

function isConditionState(value: string): value is ConditionState {
  return Object.hasOwn(CONDITION_STATES, value);
}

function isReadiness(value: string): value is Readiness {
  return Object.hasOwn(READINESSES, value);
}

export function parseConditionKind(value: string): StoredCondition['kind'] {
  if (!isConditionKind(value)) {
    throw invalidArguments(
      `Unknown condition kind "${value}". Valid kinds: ${Object.keys(CONDITION_KINDS).join(', ')}.`,
      '--kind',
    );
  }
  return value;
}

export function parseConditionState(value: string): ConditionState {
  if (!isConditionState(value)) {
    throw invalidArguments(
      `Unknown condition state "${value}". Valid states: ${Object.keys(CONDITION_STATES).join(', ')}.`,
      '--state',
    );
  }
  return value;
}

/** `--readiness ready,unknown`: any of the readinesses, in the order given. */
export function parseReadinesses(value: string): Readiness[] {
  return value.split(',').map((part) => {
    const readiness = part.trim();
    if (!isReadiness(readiness)) {
      throw invalidArguments(
        `Unknown readiness "${readiness}". Valid readinesses: ${Object.keys(READINESSES).join(', ')}.`,
        '--readiness',
      );
    }
    return readiness;
  });
}

export function parseItemId(value: string): number {
  const id = positiveInteger(value);
  if (id === undefined) {
    throw invalidArguments('A positive item ID is required.', '<item>');
  }
  return id;
}

export function parseConditionId(value: string): number {
  const id = positiveInteger(value);
  if (id === undefined) {
    throw invalidArguments(
      'A positive condition ID is required.',
      '<condition>',
    );
  }
  return id;
}

/**
 * The parser of an option that takes item IDs separated by commas, such as
 * `--item 4,7`; given again, it adds to the list. `--blocked-by` also takes
 * an ID as an item is written, `#4`.
 */
export function itemIds(
  option: '--item' | '--blocked-by',
): (value: string, previous: readonly number[] | undefined) => number[] {
  return (value, previous) => [
    ...(previous ?? []),
    ...value.split(',').map((part) => {
      const trimmed = part.trim();
      const word =
        option === '--blocked-by' ? trimmed.replace(/^#/, '') : trimmed;
      const id = positiveInteger(word);
      if (id === undefined) {
        throw invalidArguments(
          `${option} takes positive item IDs separated by commas; got "${value}".`,
          option,
        );
      }
      return id;
    }),
  ];
}

/** The parser of an option that names one other item: `682` or `#682`. */
export function otherItemId(
  option: '--duplicate-of' | '--merged-into',
): (value: string) => number {
  return (value) => {
    const id = positiveInteger(value.trim().replace(/^#/, ''));
    if (id === undefined) {
      throw invalidArguments(
        `${option} takes a positive item ID; got "${value}".`,
        option,
      );
    }
    return id;
  };
}

export function parseLimit(value: string): number {
  const limit = positiveInteger(value);
  if (limit === undefined) {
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
