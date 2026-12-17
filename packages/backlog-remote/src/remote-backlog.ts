import { setTimeout } from 'node:timers/promises';

import { Backoff } from '@zukhruf/async';
import { isEncodedReason } from '@zukhruf/rpc';
import z from 'zod';

import type {
  Backlog,
  BacklogConditions,
  BacklogFilters,
  BacklogItem,
  BacklogStats,
  BacklogStatus,
  BacklogViews,
  CheckedCondition,
  ConditionCheck,
  ConditionInput,
  ConditionState,
  ConditionsAdded,
  CreateBacklogItem,
  DatabaseDiagnostics,
  EvaluatedItem,
  GitRepository,
  ItemEvent,
  ItemQuery,
  ItemSearch,
  ItemSnapshot,
  ItemsSnapshot,
  NamedConditionInput,
  OpenDecision,
  RanCheck,
  ReadyAnswer,
  RemovedCondition,
  RepositorySummary,
  SessionWrite,
  SimilarItems,
  StoredCondition,
  UpdateBacklogItem,
  ViewScope,
} from '@agent-backlog/backlog';

import {
  OPERATIONS,
  type OperationPath,
  type Operations,
  backlogErrors,
} from './operations.ts';
import { ServerNotAnsweringError } from './server-not-answering-error.ts';

/**
 * One call of an operation, with its answer checked by the operation's own
 * schema: the intersection refuses the schema of another operation.
 */
type Call = <P extends OperationPath, T>(
  path: P,
  answer: z.ZodType<T> & Operations[P]['answer'],
  parameters: unknown[],
) => Promise<T>;

/** The body of each answer of `serveBacklog`. */
const answerBody = z.object({
  result: z.unknown().optional(),
  error: z.unknown().optional(),
});

/**
 * A backlog that a `serveBacklog` server answers, at `url` (its origin, such
 * as http://127.0.0.1:47801), with the searches of its index. Each operation
 * is one POST; an error that the server's backlog threw is thrown here as the
 * same class with its message, and a server that does not answer throws
 * `ServerNotAnsweringError`.
 */
export class RemoteBacklog implements Backlog {
  readonly conditions: RemoteConditions;
  readonly search: RemoteSearch;
  readonly views: RemoteViews;
  readonly #url: URL;

  constructor(url: string | URL) {
    this.#url = new URL('backlog/', url);
    this.conditions = new RemoteConditions(this.#call);
    this.search = new RemoteSearch(this.#call);
    this.views = new RemoteViews(this.#call);
  }

  registerRepository(repository: GitRepository): Promise<RepositorySummary> {
    return this.#call(
      'registerRepository',
      OPERATIONS.registerRepository.answer,
      [repository],
    );
  }

  getRepository(selector: string): Promise<RepositorySummary> {
    return this.#call('getRepository', OPERATIONS.getRepository.answer, [
      selector,
    ]);
  }

  findRepositoryByGitCommonDirectory(
    gitCommonDirectory: string,
  ): Promise<RepositorySummary | null> {
    return this.#call(
      'findRepositoryByGitCommonDirectory',
      OPERATIONS.findRepositoryByGitCommonDirectory.answer,
      [gitCommonDirectory],
    );
  }

  listRepositories(): Promise<RepositorySummary[]> {
    return this.#call(
      'listRepositories',
      OPERATIONS.listRepositories.answer,
      [],
    );
  }

  moveRepository(
    selector: string,
    target: GitRepository,
  ): Promise<RepositorySummary> {
    return this.#call('moveRepository', OPERATIONS.moveRepository.answer, [
      selector,
      target,
    ]);
  }

  create(
    repository: GitRepository,
    input: CreateBacklogItem,
    conditions?: readonly ConditionInput[],
    by?: SessionWrite,
  ): Promise<BacklogItem> {
    return this.#call('create', OPERATIONS.create.answer, [
      repository,
      input,
      conditions,
      by,
    ]);
  }

  update(
    id: number,
    input: UpdateBacklogItem,
    by?: SessionWrite,
  ): Promise<BacklogItem> {
    return this.#call('update', OPERATIONS.update.answer, [id, input, by]);
  }

  setStatus(
    id: number,
    status: BacklogStatus,
    by?: SessionWrite,
  ): Promise<BacklogItem> {
    return this.#call('setStatus', OPERATIONS.setStatus.answer, [
      id,
      status,
      by,
    ]);
  }

  remove(id: number, by?: SessionWrite): Promise<BacklogItem> {
    return this.#call('remove', OPERATIONS.remove.answer, [id, by]);
  }

  get(id: number): Promise<BacklogItem> {
    return this.#call('get', OPERATIONS.get.answer, [id]);
  }

  list(filters?: BacklogFilters): Promise<BacklogItem[]> {
    return this.#call('list', OPERATIONS.list.answer, [filters]);
  }

  listIds(
    ids: readonly number[],
    filters?: BacklogFilters,
  ): Promise<BacklogItem[]> {
    return this.#call('listIds', OPERATIONS.listIds.answer, [ids, filters]);
  }

  listWrittenBy(
    session: string,
    filters?: BacklogFilters,
  ): Promise<BacklogItem[]> {
    return this.#call('listWrittenBy', OPERATIONS.listWrittenBy.answer, [
      session,
      filters,
    ]);
  }

  items(ids: readonly number[]): Promise<BacklogItem[]> {
    return this.#call('items', OPERATIONS.items.answer, [ids]);
  }

  eventsOf(
    session: string,
    itemIds: readonly number[],
  ): Promise<Partial<Record<number, ItemEvent[]>>> {
    return this.#call('eventsOf', OPERATIONS.eventsOf.answer, [
      session,
      itemIds,
    ]);
  }

  stats(
    repositoryId: number | undefined,
    sinceMs: number,
  ): Promise<BacklogStats> {
    return this.#call('stats', OPERATIONS.stats.answer, [
      repositoryId,
      sinceMs,
    ]);
  }

  diagnose(): Promise<DatabaseDiagnostics> {
    return this.#call('diagnose', OPERATIONS.diagnose.answer, []);
  }

  /**
   * Sends one operation and checks its answer: the server may run another
   * commit of this repository, and a mismatch fails here with its paths
   * instead of in the caller.
   */
  #call: Call = async (path, answer, parameters) => {
    const response = await this.#post(path, parameters);
    if (!response.headers.get('content-type')?.startsWith('application/json')) {
      throw new TypeError(
        `The backlog server answered ${path} with ${response.status} and no JSON.`,
      );
    }
    const { result, error } = answerBody.parse(await response.json());
    if (isEncodedReason(error)) throw backlogErrors.decode(error);
    return answer.parse(result);
  };

  /**
   * One operation's POST, sent again after a failed fetch when a second send
   * cannot apply it twice: a read always, a write only when its connection
   * never opened, so no byte of it reached the server. fetch rejects with a
   * TypeError only when no response came. After the last send, or once the
   * retries' time is spent, it throws `ServerNotAnsweringError`.
   */
  async #post(path: OperationPath, parameters: unknown[]): Promise<Response> {
    const body = JSON.stringify(trimLeftOut(parameters));
    const giveUpAt = performance.now() + RETRY_LIMIT_MS;
    for (let retries = 0; ; retries++) {
      try {
        return await fetch(new URL(path, this.#url), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body,
        });
      } catch (error) {
        if (!(error instanceof TypeError)) throw error;
        const wait = RETRY_BACKOFF.duration(retries);
        const sendAgain =
          retries + 1 < MAX_SENDS &&
          performance.now() + wait < giveUpAt &&
          (OPERATIONS[path].effect === 'read' || neverConnected(error));
        if (!sendAgain) {
          throw new ServerNotAnsweringError(this.#url.origin, { cause: error });
        }
        await setTimeout(wait);
      }
    }
  }
}

class RemoteSearch implements ItemSearch {
  readonly #call: Call;

  constructor(call: Call) {
    this.#call = call;
  }

  keywords(words: string, filters: BacklogFilters): Promise<number[]> {
    return this.#call('search/keywords', OPERATIONS['search/keywords'].answer, [
      words,
      filters,
    ]);
  }

  similar(
    text: string,
    filters: BacklogFilters,
    limit: number,
  ): Promise<SimilarItems> {
    return this.#call('search/similar', OPERATIONS['search/similar'].answer, [
      text,
      filters,
      limit,
    ]);
  }
}

class RemoteViews implements BacklogViews {
  readonly #call: Call;

  constructor(call: Call) {
    this.#call = call;
  }

  item(id: number): Promise<ItemSnapshot> {
    return this.#call('views/item', OPERATIONS['views/item'].answer, [id]);
  }

  snapshot(query: ItemQuery): Promise<ItemsSnapshot> {
    return this.#call('views/snapshot', OPERATIONS['views/snapshot'].answer, [
      query,
    ]);
  }

  saveChecks(checks: readonly RanCheck[]): Promise<EvaluatedItem[]> {
    return this.#call(
      'views/saveChecks',
      OPERATIONS['views/saveChecks'].answer,
      [checks],
    );
  }

  ready(scope: ViewScope, checks?: readonly RanCheck[]): Promise<ReadyAnswer> {
    return this.#call('views/ready', OPERATIONS['views/ready'].answer, [
      scope,
      checks,
    ]);
  }

  create(
    repository: GitRepository,
    input: CreateBacklogItem,
    conditions: readonly NamedConditionInput[],
    by?: SessionWrite,
  ): Promise<ItemSnapshot> {
    return this.#call('views/create', OPERATIONS['views/create'].answer, [
      repository,
      input,
      conditions,
      by,
    ]);
  }

  addConditions(
    itemId: number,
    conditions: readonly NamedConditionInput[],
    by?: SessionWrite,
  ): Promise<ConditionsAdded> {
    return this.#call(
      'views/addConditions',
      OPERATIONS['views/addConditions'].answer,
      [itemId, conditions, by],
    );
  }
}

class RemoteConditions implements BacklogConditions {
  readonly #call: Call;

  constructor(call: Call) {
    this.#call = call;
  }

  add(
    itemId: number,
    inputs: readonly ConditionInput[],
    by?: SessionWrite,
  ): Promise<void> {
    return this.#call('conditions/add', OPERATIONS['conditions/add'].answer, [
      itemId,
      inputs,
      by,
    ]);
  }

  list(itemIds?: readonly number[]): Promise<StoredCondition[]> {
    return this.#call('conditions/list', OPERATIONS['conditions/list'].answer, [
      itemIds,
    ]);
  }

  get(conditionId: number): Promise<StoredCondition> {
    return this.#call('conditions/get', OPERATIONS['conditions/get'].answer, [
      conditionId,
    ]);
  }

  remove(conditionId: number, by?: SessionWrite): Promise<RemovedCondition> {
    return this.#call(
      'conditions/remove',
      OPERATIONS['conditions/remove'].answer,
      [conditionId, by],
    );
  }

  saveCheck(
    condition: CheckedCondition,
    result: { state: ConditionState; detail: string },
  ): Promise<ConditionCheck> {
    return this.#call(
      'conditions/saveCheck',
      OPERATIONS['conditions/saveCheck'].answer,
      [condition, result],
    );
  }

  markMet(
    conditionId: number,
    note: string,
    by?: SessionWrite,
  ): Promise<number> {
    return this.#call(
      'conditions/markMet',
      OPERATIONS['conditions/markMet'].answer,
      [conditionId, note, by],
    );
  }

  answer(itemId: number, answer: string, by?: SessionWrite): Promise<void> {
    return this.#call(
      'conditions/answer',
      OPERATIONS['conditions/answer'].answer,
      [itemId, answer, by],
    );
  }

  openDecisions(repositoryId: number | undefined): Promise<OpenDecision[]> {
    return this.#call(
      'conditions/openDecisions',
      OPERATIONS['conditions/openDecisions'].answer,
      [repositoryId],
    );
  }

  markReady(
    scopeItemIds: readonly number[],
    readyItemIds: readonly number[],
  ): Promise<number[]> {
    return this.#call(
      'conditions/markReady',
      OPERATIONS['conditions/markReady'].answer,
      [scopeItemIds, readyItemIds],
    );
  }

  listTriggerProseWithoutConditions(): Promise<number[]> {
    return this.#call(
      'conditions/listTriggerProseWithoutConditions',
      OPERATIONS['conditions/listTriggerProseWithoutConditions'].answer,
      [],
    );
  }

  nowMs(): Promise<number> {
    return this.#call(
      'conditions/nowMs',
      OPERATIONS['conditions/nowMs'].answer,
      [],
    );
  }
}

/**
 * The codes of a failed fetch whose connection never opened (undici puts the
 * socket's error in `cause`; a connect to several addresses gives an
 * AggregateError with the same code), so no byte of the request was sent.
 * EHOSTUNREACH and ENETUNREACH are left out: a socket that was open can fail
 * with them too.
 */
const NEVER_CONNECTED = new Set([
  'ECONNREFUSED',
  'UND_ERR_CONNECT_TIMEOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
]);

function neverConnected(error: TypeError): boolean {
  const { cause } = error;
  return (
    Error.isError(cause) &&
    'code' in cause &&
    typeof cause.code === 'string' &&
    NEVER_CONNECTED.has(cause.code)
  );
}

/**
 * Sends of one operation, and the time its retries may take. Measured from
 * the Mac to devbox (#7365): 447 ms round trip, 0.6-1.7 s a request. Four
 * sends of 1.7 s and the waits of 0.3, 0.6 and 1.2 s end within 9 s; a retry
 * whose wait would end after 10 s is not sent, so an unreachable server
 * (undici's connect timeout is 10 s) is not tried again.
 */
const MAX_SENDS = 4;
const RETRY_LIMIT_MS = 10_000;
const RETRY_BACKOFF = new Backoff({
  initial: 300,
  multiplier: 2,
  max: 1200,
  jitter: { kind: 'none' },
});

/** The arguments without the ones left out at the end, so an operation's defaults apply. */
function trimLeftOut(parameters: unknown[]): unknown[] {
  const last = parameters.findLastIndex((value) => value !== undefined);
  return parameters.slice(0, last + 1);
}
