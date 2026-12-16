import type {
  BacklogFilters,
  BacklogItem,
  BacklogStats,
  BacklogStatus,
  CreateBacklogItem,
  GitRepository,
  RepositorySummary,
  UpdateBacklogItem,
} from './backlog-item.ts';
import type {
  CheckedCondition,
  ConditionCheck,
  ConditionInput,
  ConditionState,
  OpenDecision,
  RemovedCondition,
  StoredCondition,
} from './condition.ts';
import type { DatabaseDiagnostics } from './doctor-report.ts';
import type { ItemEvent, SessionWrite } from './item-event.ts';

/**
 * The answer of an operation: the SQLite store answers at once, a remote
 * backlog over the network. A caller awaits each one. unstorage's `Driver`
 * types its operations the same way, for its memory and its HTTP drivers.
 */
export type MaybePromise<T> = T | Promise<T>;

/**
 * The operations of the backlog that its commands run. Each takes and gives
 * plain JSON values, so a backlog on another machine can answer them. Each
 * write takes the session that makes it, as `by`, and records its event in
 * the same transaction.
 */
export interface Backlog {
  readonly conditions: BacklogConditions;

  registerRepository(
    repository: GitRepository,
  ): MaybePromise<RepositorySummary>;
  getRepository(selector: string): MaybePromise<RepositorySummary>;
  findRepositoryByGitCommonDirectory(
    gitCommonDirectory: string,
  ): MaybePromise<RepositorySummary | null>;
  listRepositories(): MaybePromise<RepositorySummary[]>;
  moveRepository(
    selector: string,
    target: GitRepository,
  ): MaybePromise<RepositorySummary>;

  create(
    repository: GitRepository,
    input: CreateBacklogItem,
    conditions?: readonly ConditionInput[],
    by?: SessionWrite,
  ): MaybePromise<BacklogItem>;
  update(
    id: number,
    input: UpdateBacklogItem,
    by?: SessionWrite,
  ): MaybePromise<BacklogItem>;
  setStatus(
    id: number,
    status: BacklogStatus,
    by?: SessionWrite,
  ): MaybePromise<BacklogItem>;
  remove(id: number, by?: SessionWrite): MaybePromise<BacklogItem>;

  get(id: number): MaybePromise<BacklogItem>;
  list(filters?: BacklogFilters): MaybePromise<BacklogItem[]>;
  listIds(
    ids: readonly number[],
    filters?: BacklogFilters,
  ): MaybePromise<BacklogItem[]>;
  listWrittenBy(
    session: string,
    filters?: BacklogFilters,
  ): MaybePromise<BacklogItem[]>;
  items(ids: readonly number[]): MaybePromise<BacklogItem[]>;
  eventsOf(
    session: string,
    itemIds: readonly number[],
  ): MaybePromise<Partial<Record<number, ItemEvent[]>>>;
  stats(
    repositoryId: number | undefined,
    sinceMs: number,
  ): MaybePromise<BacklogStats>;
  diagnose(): MaybePromise<DatabaseDiagnostics>;
}

/** The operations on the conditions that hold items back. */
export interface BacklogConditions {
  add(
    itemId: number,
    inputs: readonly ConditionInput[],
    by?: SessionWrite,
  ): MaybePromise<void>;
  list(itemIds?: readonly number[]): MaybePromise<StoredCondition[]>;
  /** The condition of any kind with the id, of an open or a done item. */
  get(conditionId: number): MaybePromise<StoredCondition>;
  /** Removes a condition of any kind by its id and answers it as it was. */
  remove(
    conditionId: number,
    by?: SessionWrite,
  ): MaybePromise<RemovedCondition>;
  saveCheck(
    condition: CheckedCondition,
    result: { state: ConditionState; detail: string },
  ): MaybePromise<ConditionCheck>;
  markMet(
    conditionId: number,
    note: string,
    by?: SessionWrite,
  ): MaybePromise<number>;
  answer(itemId: number, answer: string, by?: SessionWrite): MaybePromise<void>;
  openDecisions(repositoryId: number | undefined): MaybePromise<OpenDecision[]>;
  markReady(
    scopeItemIds: readonly number[],
    readyItemIds: readonly number[],
  ): MaybePromise<number[]>;
  listTriggerProseWithoutConditions(): MaybePromise<number[]>;
  nowMs(): MaybePromise<number>;
}
