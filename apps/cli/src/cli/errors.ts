import { SQLITE_BUSY, sqliteResultCode } from '@zukhruf/sqlite-open';

import {
  AmbiguousRepositoryError,
  BacklogItemNotFoundError,
  BlockedByCycleError,
  BlockingItemRemovalError,
  CompletedIntoCycleError,
  CompletedIntoItemRemovalError,
  ConditionAlreadyMetError,
  ConditionNotFoundError,
  NoOpenDecisionError,
  OpenDecisionExistsError,
  RepositoryNotEmptyError,
  RepositoryNotFoundError,
} from '@agent-backlog/backlog';
import { ServerNotAnsweringError } from '@agent-backlog/backlog-remote';
import { GitRepositoryRequiredError } from '@agent-backlog/git-repository';

/**
 * The class of a failure fixes its exit code and its status
 * (vercel.com/design/cli, "Classify the failure").
 */
const CLASSES = {
  usage: { exitCode: 2, status: 'error' },
  'missing-input': { exitCode: 2, status: 'action_required' },
  'not-found': { exitCode: 1, status: 'error' },
  conflict: { exitCode: 1, status: 'error' },
  network: { exitCode: 1, status: 'error' },
  bug: { exitCode: 1, status: 'error' },
  cancel: { exitCode: 130, status: 'error' },
} as const;

type ErrorClass = keyof typeof CLASSES;

type NoData = Record<string, never>;

/** The data that an error of each reason carries. */
interface ReasonData {
  unknown_command: { segment: string; suggestion?: string };
  unknown_option: { option: string };
  invalid_arguments: { fields: string[] };
  terminal_required: NoData;
  missing_value: { inputs: string[] };
  missing_repository: NoData;
  ambiguous_repository: NoData;
  confirmation_required: { effects: string[] };
  openrouter_key_required: { variable: 'OPENROUTER_API_KEY' };
  item_not_found: NoData;
  condition_not_found: NoData;
  repository_not_found: NoData;
  item_has_dependents:
    | { conditions: { id: number; itemId: number }[] }
    | { completedItems: number[] };
  repository_not_empty: {
    repository: { id: number; name: string; gitCommonDirectory: string };
    itemCount: number;
    cleanConditionCount: number;
  };
  blocked_by_cycle: NoData;
  completed_into_cycle: NoData;
  decision_already_open: { condition: number };
  no_open_decision: NoData;
  condition_already_met: NoData;
  condition_checked_by_tool: { condition: number; kind: string };
  search_index_busy: NoData;
  backlog_busy: NoData;
  port_in_use: NoData;
  network_error: NoData;
  internal_error: NoData;
  canceled: NoData;
}

export type Reason = keyof ReasonData;

/** The reason registry: every reason a command can fail with, and its class. */
const REASONS = {
  unknown_command: 'usage',
  unknown_option: 'usage',
  invalid_arguments: 'usage',
  terminal_required: 'usage',
  missing_value: 'missing-input',
  missing_repository: 'missing-input',
  ambiguous_repository: 'missing-input',
  confirmation_required: 'missing-input',
  openrouter_key_required: 'missing-input',
  item_not_found: 'not-found',
  condition_not_found: 'not-found',
  repository_not_found: 'not-found',
  item_has_dependents: 'conflict',
  repository_not_empty: 'conflict',
  blocked_by_cycle: 'conflict',
  completed_into_cycle: 'conflict',
  decision_already_open: 'conflict',
  no_open_decision: 'conflict',
  condition_already_met: 'conflict',
  condition_checked_by_tool: 'conflict',
  search_index_busy: 'conflict',
  backlog_busy: 'conflict',
  port_in_use: 'conflict',
  network_error: 'network',
  internal_error: 'bug',
  canceled: 'cancel',
} as const satisfies Record<Reason, ErrorClass>;

/** The reasons that a human, not the agent, has to resolve: approve, or answer. */
const USER_ACTION_REASONS: ReadonlySet<Reason> = new Set<Reason>([
  'confirmation_required',
]);

/** A command the caller can run next; `when` says when it applies. */
export interface NextCommand {
  readonly command: string;
  readonly argv: readonly string[];
  readonly when?: string;
}

/** A command line as a next step: the words of `argv` after the bin. */
export function nextCommand(
  argv: readonly string[],
  when?: string,
): NextCommand {
  const command = ['agent-backlog', ...argv]
    .map((word) => (/^[\w@%+=:,./<>#-]+$/.test(word) ? word : `'${word}'`))
    .join(' ');
  return when === undefined ? { command, argv } : { command, argv, when };
}

interface CliErrorInit<R extends Reason> {
  readonly reason: R;
  readonly message: string;
  readonly data: ReasonData[R];
  readonly next?: readonly NextCommand[];
  readonly cause?: unknown;
}

/** A failure as the caller sees it: a reason of the registry, its data, its next steps. */
export class CliError<R extends Reason = Reason> extends Error {
  readonly reason: R;
  readonly data: ReasonData[R];
  readonly next: readonly NextCommand[];

  constructor(init: CliErrorInit<R>) {
    super(init.message, { cause: init.cause });
    this.name = 'CliError';
    this.reason = init.reason;
    this.data = init.data;
    this.next = init.next ?? [];
  }

  get class(): ErrorClass {
    return REASONS[this.reason];
  }

  get exitCode(): number {
    return CLASSES[this.class].exitCode;
  }

  get status(): 'error' | 'action_required' {
    return CLASSES[this.class].status;
  }

  get userActionRequired(): boolean {
    return USER_ACTION_REASONS.has(this.reason);
  }
}

/** A usage error: an option or operand has a value it cannot take. */
export function invalidArguments(message: string, ...fields: string[]) {
  return new CliError({
    reason: 'invalid_arguments',
    message,
    data: { fields },
  });
}

// A bare `instanceof` narrows a generic class to `CliError<any>`.
function isCliError(error: unknown): error is CliError {
  return error instanceof CliError;
}

/**
 * The reason of a thrown value. A refusal of the backlog arrives as its own
 * class from the local store and from a server alike (backlog-remote's
 * codec); the search errors cross by name only, so they are matched by it.
 */
export function toCliError(error: unknown): CliError {
  if (isCliError(error)) return error;
  const known = {
    message: Error.isError(error) ? error.message : String(error),
    cause: error,
    data: {},
  };
  if (error instanceof BacklogItemNotFoundError) {
    return new CliError({
      ...known,
      reason: 'item_not_found',
      next: [nextCommand(['items', 'list'])],
    });
  }
  if (error instanceof ConditionNotFoundError) {
    return new CliError({
      ...known,
      reason: 'condition_not_found',
      next: [nextCommand(['conditions', 'list'])],
    });
  }
  if (error instanceof RepositoryNotFoundError) {
    return new CliError({
      ...known,
      reason: 'repository_not_found',
      next: [nextCommand(['repos', 'list'])],
    });
  }
  if (error instanceof AmbiguousRepositoryError) {
    return new CliError({
      ...known,
      reason: 'ambiguous_repository',
      next: [nextCommand(['repos', 'list'])],
    });
  }
  if (error instanceof BlockingItemRemovalError) {
    return new CliError({
      ...known,
      reason: 'item_has_dependents',
      data: {
        conditions: error.conditions.map(({ id, itemId }) => ({ id, itemId })),
      },
      next: error.conditions.map(({ id }) =>
        nextCommand(['conditions', 'remove', String(id)]),
      ),
    });
  }
  if (error instanceof CompletedIntoItemRemovalError) {
    return new CliError({
      ...known,
      reason: 'item_has_dependents',
      data: { completedItems: [...error.completedItemIds] },
      next: error.completedItemIds.map((id) =>
        nextCommand(['items', 'inspect', String(id)]),
      ),
    });
  }
  if (error instanceof RepositoryNotEmptyError) {
    const { repository, itemCount, cleanConditionCount } = error;
    return new CliError({
      ...known,
      reason: 'repository_not_empty',
      data: { repository: { ...repository }, itemCount, cleanConditionCount },
      next: [
        itemCount > 0
          ? nextCommand([
              'items',
              'list',
              '--repository',
              String(repository.id),
            ])
          : nextCommand(['repos', 'list']),
      ],
    });
  }
  if (error instanceof BlockedByCycleError) {
    return new CliError({ ...known, reason: 'blocked_by_cycle' });
  }
  if (error instanceof CompletedIntoCycleError) {
    return new CliError({
      ...known,
      reason: 'completed_into_cycle',
      next: [nextCommand(['items', 'inspect', String(error.chain[0])])],
    });
  }
  if (error instanceof OpenDecisionExistsError) {
    return new CliError({
      ...known,
      reason: 'decision_already_open',
      data: { condition: error.condition },
      next: [
        nextCommand([
          'conditions',
          'resolve',
          String(error.condition),
          '--message',
          '<TEXT>',
        ]),
      ],
    });
  }
  if (error instanceof NoOpenDecisionError) {
    return new CliError({ ...known, reason: 'no_open_decision' });
  }
  if (error instanceof ConditionAlreadyMetError) {
    return new CliError({ ...known, reason: 'condition_already_met' });
  }
  if (error instanceof ServerNotAnsweringError) {
    return new CliError({
      ...known,
      reason: 'network_error',
      next: [nextCommand(['doctor'])],
    });
  }
  if (error instanceof GitRepositoryRequiredError) {
    return new CliError({
      ...known,
      reason: 'missing_repository',
      next: [nextCommand(['repos', 'list'])],
    });
  }
  if (Error.isError(error) && error.name === 'OpenRouterKeyMissingError') {
    return new CliError({
      ...known,
      reason: 'openrouter_key_required',
      data: { variable: 'OPENROUTER_API_KEY' },
    });
  }
  if (Error.isError(error) && error.name === 'SearchIndexBusyError') {
    return new CliError({ ...known, reason: 'search_index_busy' });
  }
  if (sqliteResultCode(error)?.code === SQLITE_BUSY) {
    return new CliError({
      ...known,
      reason: 'backlog_busy',
      message:
        'Another process is writing to the backlog and did not finish in time. Run the command again.',
    });
  }
  if (Error.isError(error) && 'code' in error && error.code === 'EADDRINUSE') {
    return new CliError({
      ...known,
      reason: 'port_in_use',
      next: [nextCommand(['serve', '--port', '0'])],
    });
  }
  return new CliError({ ...known, reason: 'internal_error' });
}
