import type {
  BacklogFilters,
  BacklogItem,
  BacklogStats,
  BacklogStatus,
  CompletedIntoInput,
  GitRepository,
  RepositorySummary,
  UpdateBacklogItem,
} from './backlog-item.ts';
import type {
  CheckedCondition,
  ConditionCheck,
  ConditionState,
  OpenDecision,
  RemovedCondition,
  StoredCondition,
} from './condition.ts';
import type { DatabaseDiagnostics } from './doctor-report.ts';
import type { SessionWrite } from './item-event.ts';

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
 * the same transaction. `complete` and `reopen` take the session alone, as only
 * the backlog knows whether the write changes the item, and so its action.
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
  /**
   * Marks an item done and, with `into`, links it to the item it ended in. On
   * an item that is done already, `into` writes or replaces the link and keeps
   * the completion time; without `into`, the item keeps the link it has. Only
   * `reopen` removes a link, and the completion time goes with it.
   */
  complete(
    id: number,
    into?: CompletedIntoInput,
    session?: string,
  ): MaybePromise<BacklogItem>;
  /** Marks a done item open again and deletes its link to another item. */
  reopen(id: number, session?: string): MaybePromise<BacklogItem>;
  remove(id: number, by?: SessionWrite): MaybePromise<BacklogItem>;

  get(id: number): MaybePromise<BacklogItem>;
  list(filters?: BacklogFilters): MaybePromise<BacklogItem[]>;
  listIds(
    ids: readonly number[],
    filters?: BacklogFilters,
  ): MaybePromise<BacklogItem[]>;
  items(ids: readonly number[]): MaybePromise<BacklogItem[]>;
  stats(
    repositoryId: number | undefined,
    sinceMs: number,
  ): MaybePromise<BacklogStats>;
  diagnose(): MaybePromise<DatabaseDiagnostics>;
}

/** The operations on the conditions that hold items back. */
export interface BacklogConditions {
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
  listTriggerProseWithoutConditions(): MaybePromise<number[]>;
  nowMs(): MaybePromise<number>;
}
