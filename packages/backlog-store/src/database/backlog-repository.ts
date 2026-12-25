import { mkdirSync } from 'node:fs';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';

import {
  SQLITE_CONSTRAINT_TRIGGER,
  open,
  sqliteResultCode,
} from '@zukhruf/sqlite-open';
import { transaction } from '@zukhruf/sqlite-transaction';

import {
  AmbiguousRepositoryError,
  type Backlog,
  type BacklogFilters,
  type BacklogItem,
  BacklogItemNotFoundError,
  type BacklogKind,
  type BacklogStats,
  type BacklogStatus,
  BlockingItemRemovalError,
  type CompletedInto,
  type CompletedIntoInput,
  CompletedIntoItemRemovalError,
  type ConditionInput,
  type CreateBacklogItem,
  type DatabaseDiagnostics,
  type GitRepository,
  type ItemAction,
  type ItemEvent,
  RepositoryNotEmptyError,
  RepositoryNotFoundError,
  type RepositorySummary,
  type SessionWrite,
  type UpdateBacklogItem,
  type WorkType,
  isBacklogKind,
  isBacklogStatus,
  isCompletedIntoKind,
  isItemAction,
  isWorkType,
} from '@agent-backlog/backlog';

import { getBacklogDatabasePath } from '../config/backlog-directory.ts';
import { CompletedIntoRepository } from './completed-into-repository.ts';
import { ConditionRepository } from './condition-repository.ts';
import {
  readNullableNumber,
  readNullableString,
  readNumber,
  readString,
} from './rows.ts';
import { SCHEMA_SQL, SCHEMA_UPGRADES, SCHEMA_VERSION } from './schema.ts';
import { recordSessionWrite } from './session-writes.ts';

/** An item as the search index reads it, with the version of its last write. */
export interface BacklogIndexRow {
  readonly id: number;
  readonly repository_id: number;
  readonly title: string;
  readonly description: string;
  readonly source: string | null;
  readonly kind: BacklogKind;
  readonly work_type: WorkType;
  readonly status: BacklogStatus;
  readonly version: number;
}

/** An item that was deleted, at the version of its delete. */
export interface BacklogTombstone {
  readonly deleted: { readonly id: number };
  readonly version: number;
}

export type BacklogChange = BacklogIndexRow | BacklogTombstone;

/** The columns that toBacklogItem reads, from `backlog` and this join. */
const ITEM_COLUMNS = `backlog.*, completed_into.kind AS into_kind,
  completed_into.into_item_id, into_items.title AS into_item_title`;
const COMPLETED_INTO_JOIN = `
  LEFT JOIN completed_into ON completed_into.item_id = backlog.id
  LEFT JOIN backlog_items AS into_items
    ON into_items.id = completed_into.into_item_id`;

/**
 * How long an open waits for the write lock of each upgrade step. A step that
 * rewrites the items holds the lock for seconds on a crowded machine, and the
 * longest wait measured under load was 15.6 s, so the 5 s wait of a write is
 * too short. An agent's shell tool stops a command at 120 s, so one wait ends
 * before that, while the command can still say why it failed.
 */
const UPGRADE_WAIT_MS = 60_000;

interface BacklogRepositoryOptions {
  readOnly?: boolean;
}

export class BacklogRepository implements Backlog {
  readonly databasePath: string;
  readonly conditions: ConditionRepository;
  readonly #completedInto: CompletedIntoRepository;
  readonly #database: DatabaseSync;

  constructor(directory: string, options: BacklogRepositoryOptions = {}) {
    if (!options.readOnly) mkdirSync(directory, { recursive: true });
    this.databasePath = getBacklogDatabasePath(directory);
    if (options.readOnly) {
      this.#database = open(this.databasePath, { readOnly: true });
    } else {
      this.#database = open(this.databasePath);
      try {
        this.#migrate();
      } catch (error) {
        // The caller gets no store, so it has nothing to call close() on.
        this.#database.close();
        throw error;
      }
    }
    this.conditions = new ConditionRepository(this.#database);
    this.#completedInto = new CompletedIntoRepository(this.#database);
  }

  close(): void {
    this.#database.close();
  }

  /**
   * Runs `work`, which reads with this store's operations, in one read
   * transaction: each read sees the database as of the first one.
   */
  read<T>(work: () => T extends PromiseLike<unknown> ? never : T): T {
    return transaction(this.#database, work, { mode: 'deferred' });
  }

  /**
   * Runs `work`, which reads and writes with this store's operations, in one
   * write transaction: it rolls back when `work` throws.
   */
  write<T>(work: () => T extends PromiseLike<unknown> ? never : T): T {
    return transaction(this.#database, work, { mode: 'immediate' });
  }

  registerRepository(repository: GitRepository): RepositorySummary {
    const row = this.#database
      .prepare(
        `INSERT INTO repositories (name, git_common_directory)
         VALUES (?, ?)
         ON CONFLICT (git_common_directory) DO UPDATE SET
           name = excluded.name,
           last_seen_at_ms = CAST(unixepoch('subsec') * 1000 AS INTEGER)
         RETURNING id`,
      )
      .get(repository.name, repository.gitCommonDirectory);

    if (!row) throw new Error('Repository registration returned no row.');
    return this.getRepository(String(readNumber(row, 'id')));
  }

  create(
    repository: GitRepository,
    input: CreateBacklogItem,
    conditions: readonly ConditionInput[] = [],
    by?: SessionWrite,
  ): BacklogItem {
    return transaction(
      this.#database,
      () => {
        const item = this.#insert(repository, input);
        this.conditions.add(item.id, conditions);
        recordSessionWrite(this.#database, item.id, by);
        return item;
      },
      { mode: 'immediate' },
    );
  }

  /** The items of the ids that exist, in the order of list, within the filters. */
  listIds(ids: readonly number[], filters: BacklogFilters = {}): BacklogItem[] {
    return this.#list(filters, ids);
  }

  /** The writes of the session, oldest first, by the id of the item they wrote. */
  sessionEvents(session: string): Map<number, ItemEvent[]> {
    const rows = this.#database
      .prepare(
        `SELECT item_id, action, at_ms FROM item_events
         WHERE session = ?
         ORDER BY rowid`,
      )
      .all(session);
    const events = new Map<number, ItemEvent[]>();
    for (const row of rows) {
      const itemId = readNumber(row, 'item_id');
      const action = readString(row, 'action');
      if (!isItemAction(action)) {
        throw new Error(`Unexpected item event action: ${action}`);
      }
      const event = { action, atMs: readNumber(row, 'at_ms') };
      const written = events.get(itemId);
      if (written) written.push(event);
      else events.set(itemId, [event]);
    }
    return events;
  }

  #insert(repository: GitRepository, input: CreateBacklogItem): BacklogItem {
    const registered = this.registerRepository(repository);
    const row = this.#database
      .prepare(
        `INSERT INTO backlog_items (
          repository_id,
          title,
          description,
          kind,
          work_type,
          source
        ) VALUES (?, ?, ?, ?, ?, ?)
        RETURNING id`,
      )
      .get(
        registered.id,
        input.title,
        input.description ?? '',
        input.kind,
        input.workType,
        input.source ?? null,
      );

    if (!row) throw new Error('Backlog insertion returned no row.');
    return this.get(readNumber(row, 'id'));
  }

  get(id: number): BacklogItem {
    const row = this.#database
      .prepare(
        `SELECT ${ITEM_COLUMNS} FROM backlog ${COMPLETED_INTO_JOIN}
         WHERE backlog.id = ?`,
      )
      .get(id);

    if (!row) throw new BacklogItemNotFoundError(id);
    return toBacklogItem(row);
  }

  list(filters: BacklogFilters = {}): BacklogItem[] {
    return this.#list(filters);
  }

  #list(filters: BacklogFilters, ids?: readonly number[]): BacklogItem[] {
    const clauses: string[] = [];
    const parameters: SQLInputValue[] = [];

    if (ids !== undefined) {
      clauses.push('backlog.id IN (SELECT value FROM json_each(?))');
      parameters.push(JSON.stringify(ids));
    }

    if (filters.repositoryId !== undefined) {
      clauses.push('backlog.repository_id = ?');
      parameters.push(filters.repositoryId);
    }

    if (filters.kind) {
      clauses.push('backlog.kind = ?');
      parameters.push(filters.kind);
    }

    if (filters.workType) {
      clauses.push('backlog.work_type = ?');
      parameters.push(filters.workType);
    }

    if (filters.status) {
      clauses.push('backlog.status = ?');
      parameters.push(filters.status);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.#database
      .prepare(
        `SELECT ${ITEM_COLUMNS}
         FROM backlog
         ${COMPLETED_INTO_JOIN}
         ${where}
         ORDER BY backlog.status = 'done', backlog.updated_at_ms DESC, backlog.id DESC`,
      )
      .all(...parameters);

    return rows.map(toBacklogItem);
  }

  /**
   * The items of the ids, in the order of the ids: a search gives them best
   * first. An id that is gone is left out, as a delete can land between the
   * search and this read.
   */
  items(ids: readonly number[]): BacklogItem[] {
    const rows = this.#database
      .prepare(
        `SELECT ${ITEM_COLUMNS}
         FROM json_each(?) AS wanted
         JOIN backlog ON backlog.id = wanted.value
         ${COMPLETED_INTO_JOIN}
         ORDER BY wanted.key`,
      )
      .all(JSON.stringify(ids));

    return rows.map(toBacklogItem);
  }

  listRepositories(): RepositorySummary[] {
    return this.#database
      .prepare(
        `SELECT *
         FROM repository_backlog_summary
         ORDER BY last_item_update_ms DESC, last_seen_at_ms DESC, name`,
      )
      .all()
      .map(toRepositorySummary);
  }

  findRepositoryByGitCommonDirectory(
    gitCommonDirectory: string,
  ): RepositorySummary | null {
    const row = this.#database
      .prepare(
        `SELECT * FROM repository_backlog_summary
         WHERE git_common_directory = ?`,
      )
      .get(gitCommonDirectory);

    return row ? toRepositorySummary(row) : null;
  }

  diagnose(): DatabaseDiagnostics {
    const sqliteVersionRow = this.#database
      .prepare('SELECT sqlite_version() AS sqlite_version')
      .get();
    const schemaVersionRow = this.#database
      .prepare('PRAGMA user_version')
      .get();
    const integrityMessages = this.#database
      .prepare('PRAGMA integrity_check')
      .all()
      .map((row) => readString(row, 'integrity_check'));
    const foreignKeyViolationCount = this.#database
      .prepare('PRAGMA foreign_key_check')
      .all().length;

    if (!sqliteVersionRow || !schemaVersionRow) {
      throw new Error('Could not read SQLite diagnostic information.');
    }

    return {
      databasePath: this.databasePath,
      foreignKeyViolationCount,
      integrityMessages,
      schemaVersion: readNumber(schemaVersionRow, 'user_version'),
      sqliteVersion: readString(sqliteVersionRow, 'sqlite_version'),
    };
  }

  getRepository(selector: string): RepositorySummary {
    const id = Number(selector);
    const rows =
      Number.isSafeInteger(id) && id > 0
        ? this.#database
            .prepare('SELECT * FROM repository_backlog_summary WHERE id = ?')
            .all(id)
        : this.#database
            .prepare(
              `SELECT * FROM repository_backlog_summary
             WHERE name = ? COLLATE NOCASE`,
            )
            .all(selector);

    const [row, ...others] = rows;
    if (!row) throw new RepositoryNotFoundError(selector);
    if (others.length > 0) throw new AmbiguousRepositoryError(selector);
    return toRepositorySummary(row);
  }

  /**
   * Points a registered repository at the Git common directory of its moved or
   * re-cloned checkout, keeping its id and items. The first command in the new
   * checkout registers an empty repository there; the move deletes it. An item
   * filed there keeps its filed repository: both rows stand for one repository,
   * so the filed row takes the id that stays.
   */
  moveRepository(selector: string, target: GitRepository): RepositorySummary {
    return transaction(
      this.#database,
      () => {
        const moving = this.getRepository(selector);
        const occupant = this.findRepositoryByGitCommonDirectory(
          target.gitCommonDirectory,
        );
        if (occupant && occupant.id !== moving.id) {
          this.#database
            .prepare(
              'UPDATE filed_items SET repository_id = ? WHERE repository_id = ?',
            )
            .run(moving.id, occupant.id);
          this.#deleteEmptyRepository(occupant);
        }
        this.#database
          .prepare(
            `UPDATE repositories SET
               name = ?,
               git_common_directory = ?,
               last_seen_at_ms = CAST(unixepoch('subsec') * 1000 AS INTEGER)
             WHERE id = ?`,
          )
          .run(target.name, target.gitCommonDirectory, moving.id);
        return this.getRepository(String(moving.id));
      },
      { mode: 'immediate' },
    );
  }

  #deleteEmptyRepository(repository: RepositorySummary): void {
    const cleanRow = this.#database
      .prepare(
        'SELECT COUNT(*) AS count FROM clean_conditions WHERE repository_id = ?',
      )
      .get(repository.id);
    const cleanCount = cleanRow ? readNumber(cleanRow, 'count') : 0;
    if (repository.totalCount > 0 || cleanCount > 0) {
      throw new RepositoryNotEmptyError(
        repository,
        repository.totalCount,
        cleanCount,
      );
    }
    this.#database
      .prepare('DELETE FROM repositories WHERE id = ?')
      .run(repository.id);
  }

  update(id: number, input: UpdateBacklogItem, by?: SessionWrite): BacklogItem {
    return transaction(
      this.#database,
      () => {
        const item = this.#update(id, input);
        recordSessionWrite(this.#database, item.id, by);
        return item;
      },
      { mode: 'immediate' },
    );
  }

  #update(id: number, input: UpdateBacklogItem): BacklogItem {
    this.get(id);
    const assignments: string[] = [];
    const parameters: SQLInputValue[] = [];

    if (input.repositoryId !== undefined) {
      assignments.push('repository_id = ?');
      parameters.push(input.repositoryId);
    }

    if (input.title !== undefined) {
      assignments.push('title = ?');
      parameters.push(input.title);
    }

    if (input.description !== undefined) {
      assignments.push('description = ?');
      parameters.push(input.description);
    }

    if (input.kind !== undefined) {
      assignments.push('kind = ?');
      parameters.push(input.kind);
    }

    if (input.workType !== undefined) {
      assignments.push('work_type = ?');
      parameters.push(input.workType);
    }

    if (input.source !== undefined) {
      assignments.push('source = ?');
      parameters.push(input.source);
    }

    if (assignments.length === 0) return this.get(id);

    parameters.push(id);
    this.#database
      .prepare(
        `UPDATE backlog_items SET ${assignments.join(', ')} WHERE id = ?`,
      )
      .run(...parameters);

    return this.get(id);
  }

  stats(repositoryId: number | undefined, sinceMs: number): BacklogStats {
    const result: BacklogStats = {
      openByKind: { feature: 0, defect: 0, risk: 0, debt: 0 },
      openByWorkType: { business: 0, internal: 0, change: 0, unplanned: 0 },
      doneSinceByKind: { feature: 0, defect: 0, risk: 0, debt: 0 },
      doneSinceByWorkType: {
        business: 0,
        internal: 0,
        change: 0,
        unplanned: 0,
      },
      openTotal: 0,
      doneSinceTotal: 0,
      sinceMs,
    };

    const scope = repositoryId === undefined ? '' : 'AND repository_id = ?';
    const scopeParameters: SQLInputValue[] =
      repositoryId === undefined ? [] : [repositoryId];
    const openRows = this.#database
      .prepare(
        `SELECT kind, work_type, COUNT(*) AS item_count
         FROM backlog
         WHERE status = 'open' ${scope}
         GROUP BY kind, work_type`,
      )
      .all(...scopeParameters);
    const doneRows = this.#database
      .prepare(
        `SELECT kind, work_type, COUNT(*) AS item_count
         FROM backlog
         WHERE status = 'done' AND completed_at_ms >= ? ${scope}
         GROUP BY kind, work_type`,
      )
      .all(sinceMs, ...scopeParameters);

    for (const row of openRows) {
      const { kind, workType, itemCount } = readStatsRow(row);
      result.openByKind[kind] += itemCount;
      result.openByWorkType[workType] += itemCount;
      result.openTotal += itemCount;
    }

    for (const row of doneRows) {
      const { kind, workType, itemCount } = readStatsRow(row);
      result.doneSinceByKind[kind] += itemCount;
      result.doneSinceByWorkType[workType] += itemCount;
      result.doneSinceTotal += itemCount;
    }

    return result;
  }

  setStatus(id: number, status: BacklogStatus, by?: SessionWrite): BacklogItem {
    return transaction(
      this.#database,
      () => {
        const item = this.#setStatus(id, status);
        recordSessionWrite(this.#database, item.id, by);
        return item;
      },
      { mode: 'immediate' },
    );
  }

  complete(
    id: number,
    into?: CompletedIntoInput,
    session?: string,
  ): BacklogItem {
    return transaction(
      this.#database,
      () => {
        const completes = this.get(id).status === 'open';
        if (completes) this.#setStatus(id, 'done');
        const links =
          into !== undefined && this.#completedInto.record(id, into);
        if (completes || links) {
          this.#recordAction(id, completes ? 'done' : 'update', session);
        }
        return this.get(id);
      },
      { mode: 'immediate' },
    );
  }

  reopen(id: number, session?: string): BacklogItem {
    return transaction(
      this.#database,
      () => {
        const item = this.get(id);
        if (item.status === 'open') return item;
        const reopened = this.#setStatus(id, 'open');
        this.#recordAction(id, 'reopen', session);
        return reopened;
      },
      { mode: 'immediate' },
    );
  }

  #recordAction(id: number, action: ItemAction, session?: string): void {
    if (session === undefined) return;
    recordSessionWrite(this.#database, id, { session, action });
  }

  #setStatus(id: number, status: BacklogStatus): BacklogItem {
    this.get(id);
    if (status === 'open') this.#completedInto.delete(id);
    this.#database
      .prepare(
        `UPDATE backlog_items
         SET completed_at_ms = CASE
           WHEN ? = 'done'
             THEN CAST(unixepoch('subsec') * 1000 AS INTEGER)
           ELSE NULL
         END
         WHERE id = ?`,
      )
      .run(status, id);

    return this.get(id);
  }

  remove(id: number, by?: SessionWrite): BacklogItem {
    return transaction(
      this.#database,
      () => {
        const item = this.#remove(id);
        recordSessionWrite(this.#database, item.id, by);
        return item;
      },
      { mode: 'immediate' },
    );
  }

  #remove(id: number): BacklogItem {
    const item = this.get(id);
    try {
      this.#database.prepare('DELETE FROM backlog_items WHERE id = ?').run(id);
    } catch (error) {
      if (sqliteResultCode(error)?.extendedCode === SQLITE_CONSTRAINT_TRIGGER) {
        const conditions = this.#blockingConditions(id);
        if (conditions.length > 0) {
          throw new BlockingItemRemovalError(id, conditions);
        }
        const completedItemIds = this.#completedInto.itemsCompletedInto(id);
        if (completedItemIds.length > 0) {
          throw new CompletedIntoItemRemovalError(id, completedItemIds);
        }
      }
      throw error;
    }
    return item;
  }

  /** The blocked-by conditions that wait on item `id`, oldest first. */
  #blockingConditions(id: number) {
    return this.#database
      .prepare(
        `SELECT id, item_id FROM blocked_by_conditions
         WHERE blocking_item_id = ? ORDER BY id`,
      )
      .all(id)
      .map((row) => ({
        id: readNumber(row, 'id'),
        itemId: readNumber(row, 'item_id'),
      }));
  }

  /**
   * The items written after version `since` and the items deleted after it,
   * in version order; every item and every tombstone when `since` is null.
   * The changes stream of the search index reads it (elt IterableSource,
   * "Changes since a version").
   */
  *changes(since: number | null): Generator<BacklogChange> {
    const rows = this.#database
      .prepare(
        `SELECT id, repository_id, title, description, source, kind,
           work_type, status, version, 0 AS deleted
         FROM backlog_items
         WHERE version > ?
         UNION ALL
         SELECT item_id, NULL, NULL, NULL, NULL, NULL, NULL, NULL, version,
           1 AS deleted
         FROM backlog_item_tombstones
         WHERE version > ?
         ORDER BY version`,
      )
      // Every version is at least 1, so 0 reads every change.
      .iterate(since ?? 0, since ?? 0);

    for (const row of rows) {
      yield readNumber(row, 'deleted') === 1
        ? {
            deleted: { id: readNumber(row, 'id') },
            version: readNumber(row, 'version'),
          }
        : toIndexRow(row);
    }
  }

  /** The version of the last item write, 0 for an empty backlog. */
  latestVersion(): number {
    const row = this.#database
      .prepare('SELECT coalesce(max(version), 0) AS version FROM backlog_items')
      .get();
    if (!row) throw new Error('Could not read the latest backlog version.');
    return readNumber(row, 'version');
  }

  #migrate(): void {
    const version = this.#schemaVersion(this.#database);
    if (version === SCHEMA_VERSION) return;
    // Called for its throw: a file that this build does not support fails here,
    // because a wait for the lock cannot help it.
    this.#upgradeSql(version);
    using database = open(this.databasePath, { timeout: UPGRADE_WAIT_MS });
    // Another process can open the same file at the same time, so each step
    // reads the version again inside its own write transaction.
    while (
      transaction(database, () => this.#upgrade(database), {
        mode: 'immediate',
      })
    ) {
      // One step done; the next transaction reads the version again.
    }
  }

  /** Takes the file one step toward SCHEMA_VERSION; false when it is there. */
  #upgrade(database: DatabaseSync): boolean {
    const version = this.#schemaVersion(database);
    if (version === SCHEMA_VERSION) return false;
    database.exec(this.#upgradeSql(version));
    database.exec(
      `PRAGMA user_version = ${version === 0 ? SCHEMA_VERSION : version + 1}`,
    );
    return true;
  }

  /** The SQL of the step from `version`; throws when this build has none. */
  #upgradeSql(version: number): string {
    const upgrade = version === 0 ? SCHEMA_SQL : SCHEMA_UPGRADES.get(version);
    if (upgrade === undefined) {
      throw new Error(
        `Unsupported database schema ${version}; this build expects schema ${SCHEMA_VERSION}.`,
      );
    }
    return upgrade;
  }

  #schemaVersion(database: DatabaseSync): number {
    const row = database.prepare('PRAGMA user_version').get();
    if (!row) throw new Error('Could not read the SQLite schema version.');
    return readNumber(row, 'user_version');
  }
}

function toIndexRow(row: Record<string, unknown>): BacklogIndexRow {
  return {
    id: readNumber(row, 'id'),
    repository_id: readNumber(row, 'repository_id'),
    title: readString(row, 'title'),
    description: readString(row, 'description'),
    source: readNullableString(row, 'source'),
    kind: readKind(row),
    work_type: readWorkType(row),
    status: readStatus(row),
    version: readNumber(row, 'version'),
  };
}

function toBacklogItem(row: Record<string, unknown>): BacklogItem {
  const completedInto = toCompletedInto(row);
  return {
    id: readNumber(row, 'id'),
    repositoryId: readNumber(row, 'repository_id'),
    repositoryName: readString(row, 'repository_name'),
    gitCommonDirectory: readString(row, 'git_common_directory'),
    title: readString(row, 'title'),
    description: readString(row, 'description'),
    kind: readKind(row),
    workType: readWorkType(row),
    status: readStatus(row),
    source: readNullableString(row, 'source'),
    createdAtMs: readNumber(row, 'created_at_ms'),
    updatedAtMs: readNumber(row, 'updated_at_ms'),
    completedAtMs: readNullableNumber(row, 'completed_at_ms'),
    ...(completedInto === undefined ? {} : { completedInto }),
  };
}

function toCompletedInto(
  row: Record<string, unknown>,
): CompletedInto | undefined {
  const kind = readNullableString(row, 'into_kind');
  if (kind === null) return undefined;
  if (!isCompletedIntoKind(kind)) {
    throw new Error(`Unexpected kind of a completed item: ${kind}`);
  }
  return {
    kind,
    itemId: readNumber(row, 'into_item_id'),
    itemTitle: readString(row, 'into_item_title'),
  };
}

function toRepositorySummary(row: Record<string, unknown>): RepositorySummary {
  return {
    id: readNumber(row, 'id'),
    name: readString(row, 'name'),
    gitCommonDirectory: readString(row, 'git_common_directory'),
    createdAtMs: readNumber(row, 'created_at_ms'),
    lastSeenAtMs: readNumber(row, 'last_seen_at_ms'),
    totalCount: readNumber(row, 'total_count'),
    openCount: readNumber(row, 'open_count'),
    doneCount: readNumber(row, 'done_count'),
    openDefectCount: readNumber(row, 'open_defect_count'),
    lastItemUpdateMs: readNullableNumber(row, 'last_item_update_ms'),
  };
}

function readStatsRow(row: Record<string, unknown>): {
  kind: BacklogKind;
  workType: WorkType;
  itemCount: number;
} {
  return {
    kind: readKind(row),
    workType: readWorkType(row),
    itemCount: readNumber(row, 'item_count'),
  };
}

function readKind(row: Record<string, unknown>): BacklogKind {
  const kind = readString(row, 'kind');
  if (!isBacklogKind(kind)) {
    throw new Error(`Unexpected backlog kind: ${kind}`);
  }
  return kind;
}

function readWorkType(row: Record<string, unknown>): WorkType {
  const workType = readString(row, 'work_type');
  if (!isWorkType(workType)) {
    throw new Error(`Unexpected backlog work type: ${workType}`);
  }
  return workType;
}

function readStatus(row: Record<string, unknown>): BacklogStatus {
  const status = readString(row, 'status');
  if (!isBacklogStatus(status)) {
    throw new Error(`Unexpected backlog status: ${status}`);
  }
  return status;
}
