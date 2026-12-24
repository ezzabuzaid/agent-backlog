import type { DatabaseSync, SQLInputValue } from 'node:sqlite';

import {
  SQLITE_CONSTRAINT_FOREIGNKEY,
  sqliteResultCode,
} from '@zukhruf/sqlite-open';
import { transaction } from '@zukhruf/sqlite-transaction';

import {
  type BacklogConditions,
  BacklogItemNotFoundError,
  BlockedByCycleError,
  type CheckedCondition,
  ConditionAlreadyMetError,
  type ConditionCheck,
  type ConditionInput,
  ConditionNotFoundError,
  type ConditionState,
  NoOpenDecisionError,
  type OpenDecision,
  OpenDecisionExistsError,
  type RemovedCondition,
  type SessionWrite,
  type StoredCondition,
} from '@agent-backlog/backlog';

import {
  readNullableNumber,
  readNullableString,
  readNumber,
  readString,
} from './rows.ts';
import { recordSessionWrite } from './session-writes.ts';

const SQLITE_CONSTRAINT_PRIMARYKEY = 1555;

/** The condition rows of the backlog database. */
export class ConditionRepository implements BacklogConditions {
  readonly #database: DatabaseSync;

  constructor(database: DatabaseSync) {
    this.#database = database;
  }

  add(
    itemId: number,
    inputs: readonly ConditionInput[],
    by?: SessionWrite,
  ): void {
    transaction(
      this.#database,
      () => {
        for (const input of inputs) this.#insert(itemId, input);
        recordSessionWrite(this.#database, itemId, by);
      },
      { mode: 'immediate' },
    );
  }

  /** The conditions of the given items, or of every open item. */
  list(itemIds?: readonly number[]): StoredCondition[] {
    const scope =
      itemIds === undefined
        ? `kinds.item_id IN (SELECT id FROM backlog_items WHERE status = 'open')`
        : `kinds.item_id IN (SELECT value FROM json_each(?))`;
    const parameters: SQLInputValue[] =
      itemIds === undefined ? [] : [JSON.stringify(itemIds)];
    return this.#read(scope, parameters);
  }

  get(conditionId: number): StoredCondition {
    const [condition] = this.#read('kinds.id = ?', [conditionId]);
    if (!condition) throw new ConditionNotFoundError(conditionId);
    return condition;
  }

  /**
   * Deletes a condition of any kind by its id, with its check, met note or
   * answer, and keeps it as it was in its tombstone. The id is not given again
   * (ADR 0002), so a later removal of it finds no condition.
   */
  remove(conditionId: number, by?: SessionWrite): RemovedCondition {
    return transaction(
      this.#database,
      () => {
        const [condition] = this.#read('kinds.id = ?', [conditionId]);
        if (!condition) throw new ConditionNotFoundError(conditionId);
        const row = this.#database
          .prepare(
            `INSERT INTO condition_tombstones
               (condition_id, item_id, kind, content, created_at_ms)
             VALUES (?, ?, ?,
               json_remove(?, '$.id', '$.itemId', '$.kind', '$.createdAtMs'),
               ?)
             RETURNING removed_at_ms`,
          )
          .get(
            condition.id,
            condition.itemId,
            condition.kind,
            JSON.stringify(condition),
            condition.createdAtMs,
          );
        if (!row) throw new Error('Writing the tombstone returned no row.');
        this.#run('DELETE FROM conditions WHERE id = ?', [condition.id]);
        recordSessionWrite(this.#database, condition.itemId, by);
        return {
          ...condition,
          removedAtMs: readNumber(row, 'removed_at_ms'),
        };
      },
      { mode: 'immediate' },
    );
  }

  /**
   * The conditions of every kind whose kind row matches `scope`, oldest
   * first: by id, which AUTOINCREMENT gives in the order of creation, since
   * the conditions that one command adds can share a millisecond.
   */
  #read(scope: string, parameters: SQLInputValue[]): StoredCondition[] {
    return [
      ...this.#all(
        `SELECT kinds.*, conditions.created_at_ms,
           blocking.status AS blocking_status
         FROM blocked_by_conditions AS kinds
         JOIN conditions ON conditions.id = kinds.id
         JOIN backlog_items AS blocking
           ON blocking.id = kinds.blocking_item_id
         WHERE ${scope}`,
        parameters,
      ).map(toBlockedBy),
      ...this.#all(
        `SELECT kinds.*, conditions.created_at_ms,
           checks.state, checks.detail, checks.checked_at_ms
         FROM published_conditions AS kinds
         JOIN conditions ON conditions.id = kinds.id
         LEFT JOIN published_checks AS checks
           ON checks.condition_id = kinds.id
         WHERE ${scope}`,
        parameters,
      ).map(toPublished),
      ...this.#all(
        `SELECT kinds.*, conditions.created_at_ms,
           checks.state, checks.detail, checks.checked_at_ms,
           repositories.name AS repository_name,
           repositories.git_common_directory
         FROM clean_conditions AS kinds
         JOIN conditions ON conditions.id = kinds.id
         JOIN repositories ON repositories.id = kinds.repository_id
         LEFT JOIN clean_checks AS checks
           ON checks.condition_id = kinds.id
         WHERE ${scope}`,
        parameters,
      ).map(toClean),
      ...this.#all(
        `SELECT kinds.*, conditions.created_at_ms,
           until_met.note, until_met.met_at_ms
         FROM until_conditions AS kinds
         JOIN conditions ON conditions.id = kinds.id
         LEFT JOIN until_met ON until_met.condition_id = kinds.id
         WHERE ${scope}`,
        parameters,
      ).map(toUntil),
      ...this.#all(
        `SELECT kinds.*, conditions.created_at_ms,
           decision_answers.answer, decision_answers.answered_at_ms
         FROM decision_conditions AS kinds
         JOIN conditions ON conditions.id = kinds.id
         LEFT JOIN decision_answers
           ON decision_answers.condition_id = kinds.id
         WHERE ${scope}`,
        parameters,
      ).map(toDecision),
    ].sort((first, second) => first.id - second.id);
  }

  saveCheck(
    condition: CheckedCondition,
    result: { state: ConditionState; detail: string },
  ): ConditionCheck {
    const table =
      condition.kind === 'published' ? 'published_checks' : 'clean_checks';
    const row = this.#database
      .prepare(
        `INSERT INTO ${table} (condition_id, state, detail) VALUES (?, ?, ?)
         ON CONFLICT (condition_id) DO UPDATE SET
           state = excluded.state,
           detail = excluded.detail,
           checked_at_ms = excluded.checked_at_ms
         RETURNING state, detail, checked_at_ms`,
      )
      .get(condition.id, result.state, result.detail);

    if (!row) throw new Error('Saving the check returned no row.');
    return toCheck(row);
  }

  /** Marks an until condition met and returns the id of its item. */
  markMet(conditionId: number, note: string, by?: SessionWrite): number {
    return transaction(
      this.#database,
      () => {
        const itemId = this.#markMet(conditionId, note);
        recordSessionWrite(this.#database, itemId, by);
        return itemId;
      },
      { mode: 'immediate' },
    );
  }

  #markMet(conditionId: number, note: string): number {
    const row = this.#database
      .prepare('SELECT item_id FROM until_conditions WHERE id = ?')
      .get(conditionId);
    if (!row) throw new ConditionNotFoundError(conditionId, 'until');
    try {
      this.#database
        .prepare('INSERT INTO until_met (condition_id, note) VALUES (?, ?)')
        .run(conditionId, note);
    } catch (error) {
      if (
        sqliteResultCode(error)?.extendedCode === SQLITE_CONSTRAINT_PRIMARYKEY
      ) {
        throw new ConditionAlreadyMetError(conditionId);
      }
      throw error;
    }
    return readNumber(row, 'item_id');
  }

  /** The decision that the item waits on, the oldest when it has several. */
  #openDecision(itemId: number): OpenDecision | undefined {
    return this.#openDecisions('decisions.item_id = ?', [itemId]).at(0);
  }

  /** The decisions that wait for an answer, in one repository or in all. */
  openDecisions(repositoryId: number | undefined): OpenDecision[] {
    return repositoryId === undefined
      ? this.#openDecisions('true', [])
      : this.#openDecisions('backlog.repository_id = ?', [repositoryId]);
  }

  #openDecisions(clause: string, parameters: SQLInputValue[]): OpenDecision[] {
    return this.#all(
      `SELECT decisions.id AS condition_id, decisions.item_id,
         decisions.question, conditions.created_at_ms,
         backlog.title AS item_title, backlog.repository_name
       FROM decision_conditions AS decisions
       JOIN conditions ON conditions.id = decisions.id
       JOIN backlog ON backlog.id = decisions.item_id
       WHERE backlog.status = 'open'
         AND NOT EXISTS (
           SELECT 1 FROM decision_answers
           WHERE decision_answers.condition_id = decisions.id
         )
         AND ${clause}
       ORDER BY conditions.created_at_ms, decisions.id`,
      parameters,
    ).map((row) => ({
      conditionId: readNumber(row, 'condition_id'),
      itemId: readNumber(row, 'item_id'),
      itemTitle: readString(row, 'item_title'),
      repositoryName: readString(row, 'repository_name'),
      question: readString(row, 'question'),
      createdAtMs: readNumber(row, 'created_at_ms'),
    }));
  }

  /** Records the answer to the question that the item waits on. */
  answer(itemId: number, answer: string, by?: SessionWrite): void {
    transaction(
      this.#database,
      () => {
        const open = this.#openDecision(itemId);
        if (!open) throw new NoOpenDecisionError(itemId);
        this.#run(
          'INSERT INTO decision_answers (condition_id, answer) VALUES (?, ?)',
          [open.conditionId, answer],
        );
        recordSessionWrite(this.#database, itemId, by);
      },
      { mode: 'immediate' },
    );
  }

  /**
   * Records which items of the scope are ready now, and returns the ids of the
   * ones that were not ready at the last record.
   */
  markReady(
    scopeItemIds: readonly number[],
    readyItemIds: readonly number[],
  ): number[] {
    return transaction(
      this.#database,
      () => {
        const ready = JSON.stringify(readyItemIds);
        const newlyReady = this.#all(
          `SELECT value AS item_id FROM json_each(?)
           WHERE value NOT IN (SELECT item_id FROM ready_marks)`,
          [ready],
        ).map((row) => readNumber(row, 'item_id'));
        this.#database
          .prepare(
            `DELETE FROM ready_marks
             WHERE item_id IN (SELECT value FROM json_each(?))
               AND item_id NOT IN (SELECT value FROM json_each(?))`,
          )
          .run(JSON.stringify(scopeItemIds), ready);
        this.#database
          .prepare(
            `INSERT INTO ready_marks (item_id)
             SELECT value FROM json_each(?) WHERE true
             ON CONFLICT (item_id) DO NOTHING`,
          )
          .run(ready);
        return newlyReady;
      },
      { mode: 'immediate' },
    );
  }

  /** Open items whose description names a trigger in prose only. */
  listTriggerProseWithoutConditions(): number[] {
    return this.#all(
      `SELECT id FROM backlog_items AS items
       WHERE status = 'open'
         AND instr(description, 'Trigger:') > 0
         AND NOT EXISTS (SELECT 1 FROM conditions WHERE item_id = items.id)
       ORDER BY id`,
      [],
    ).map((row) => readNumber(row, 'id'));
  }

  /** The time of the database clock, the clock of every stored timestamp. */
  nowMs(): number {
    const row = this.#database
      .prepare(`SELECT CAST(unixepoch('subsec') * 1000 AS INTEGER) AS now_ms`)
      .get();
    if (!row) throw new Error('Could not read the database clock.');
    return readNumber(row, 'now_ms');
  }

  /**
   * Writes the condition row and the row of its kind with the same id. A
   * condition of the same item and fields is there already when the kind row
   * stores nothing, so the condition row goes again.
   */
  #insert(itemId: number, input: ConditionInput): void {
    if (input.kind === 'decision') this.#refuseSecondOpenDecision(itemId);
    if (input.kind === 'blocked-by') {
      this.#refuseCycle(itemId, input.blockingItemId);
    }
    const row = this.#database
      .prepare(
        'INSERT INTO conditions (item_id, kind) VALUES (?, ?) RETURNING id',
      )
      .get(itemId, input.kind);
    if (!row) throw new Error('Adding the condition returned no row.');
    const id = readNumber(row, 'id');
    if (this.#insertKind(id, itemId, input) === 0) {
      this.#run('DELETE FROM conditions WHERE id = ?', [id]);
    }
  }

  /** Writes the row of the condition's kind; the count of rows it wrote. */
  #insertKind(id: number, itemId: number, input: ConditionInput): number {
    switch (input.kind) {
      case 'blocked-by':
        return this.#insertBlockedBy(id, itemId, input.blockingItemId);
      case 'published':
        return this.#run(
          `INSERT INTO published_conditions (id, item_id, package_name, version_range)
           VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING`,
          [id, itemId, input.packageName, input.range],
        );
      case 'clean':
        return this.#run(
          `INSERT INTO clean_conditions (id, item_id, repository_id, glob)
           VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING`,
          [id, itemId, input.repositoryId, input.glob],
        );
      case 'until':
        return this.#run(
          'INSERT INTO until_conditions (id, item_id, text) VALUES (?, ?, ?)',
          [id, itemId, input.text],
        );
      case 'decision':
        return this.#run(
          'INSERT INTO decision_conditions (id, item_id, question) VALUES (?, ?, ?)',
          [id, itemId, input.question],
        );
    }
  }

  /** `decide` names an item, so an item waits on one question at a time. */
  #refuseSecondOpenDecision(itemId: number): void {
    const open = this.#openDecision(itemId);
    if (open) {
      throw new OpenDecisionExistsError(
        itemId,
        open.question,
        open.conditionId,
      );
    }
  }

  #refuseCycle(itemId: number, blockingItemId: number): void {
    const cycle = this.#database
      .prepare(
        `WITH RECURSIVE reached (id) AS (
           SELECT ?
           UNION
           SELECT edges.blocking_item_id
           FROM blocked_by_conditions AS edges
           JOIN reached ON edges.item_id = reached.id
         )
         SELECT 1 FROM reached WHERE id = ?`,
      )
      .get(blockingItemId, itemId);
    if (cycle) throw new BlockedByCycleError(itemId, blockingItemId);
  }

  #insertBlockedBy(id: number, itemId: number, blockingItemId: number): number {
    try {
      return this.#run(
        `INSERT INTO blocked_by_conditions (id, item_id, blocking_item_id)
         VALUES (?, ?, ?) ON CONFLICT DO NOTHING`,
        [id, itemId, blockingItemId],
      );
    } catch (error) {
      if (
        sqliteResultCode(error)?.extendedCode === SQLITE_CONSTRAINT_FOREIGNKEY
      ) {
        throw new BacklogItemNotFoundError(blockingItemId);
      }
      throw error;
    }
  }

  /** Runs a write; the count of rows it changed. */
  #run(sql: string, parameters: SQLInputValue[]): number {
    return Number(this.#database.prepare(sql).run(...parameters).changes);
  }

  #all(sql: string, parameters: SQLInputValue[]): Record<string, unknown>[] {
    return this.#database.prepare(sql).all(...parameters);
  }
}

function base(row: Record<string, unknown>) {
  return {
    id: readNumber(row, 'id'),
    itemId: readNumber(row, 'item_id'),
    createdAtMs: readNumber(row, 'created_at_ms'),
  };
}

function toBlockedBy(row: Record<string, unknown>): StoredCondition {
  return {
    kind: 'blocked-by',
    ...base(row),
    blockingItemId: readNumber(row, 'blocking_item_id'),
    blockingItemDone: readString(row, 'blocking_status') === 'done',
  };
}

function toPublished(row: Record<string, unknown>): StoredCondition {
  return {
    kind: 'published',
    ...base(row),
    packageName: readString(row, 'package_name'),
    range: readString(row, 'version_range'),
    check: toNullableCheck(row),
  };
}

function toClean(row: Record<string, unknown>): StoredCondition {
  return {
    kind: 'clean',
    ...base(row),
    repositoryId: readNumber(row, 'repository_id'),
    repositoryName: readString(row, 'repository_name'),
    gitCommonDirectory: readString(row, 'git_common_directory'),
    glob: readString(row, 'glob'),
    check: toNullableCheck(row),
  };
}

function toUntil(row: Record<string, unknown>): StoredCondition {
  const note = readNullableString(row, 'note');
  const metAtMs = readNullableNumber(row, 'met_at_ms');
  return {
    kind: 'until',
    ...base(row),
    text: readString(row, 'text'),
    met: note === null || metAtMs === null ? null : { note, metAtMs },
  };
}

function toDecision(row: Record<string, unknown>): StoredCondition {
  const text = readNullableString(row, 'answer');
  const answeredAtMs = readNullableNumber(row, 'answered_at_ms');
  return {
    kind: 'decision',
    ...base(row),
    question: readString(row, 'question'),
    answer:
      text === null || answeredAtMs === null ? null : { text, answeredAtMs },
  };
}

function toNullableCheck(row: Record<string, unknown>): ConditionCheck | null {
  return row.checked_at_ms === null ? null : toCheck(row);
}

function toCheck(row: Record<string, unknown>): ConditionCheck {
  const state = readString(row, 'state');
  if (state !== 'met' && state !== 'not-met' && state !== 'unknown') {
    throw new Error(`Unexpected check state: ${state}`);
  }
  return {
    state,
    detail: readString(row, 'detail'),
    checkedAtMs: readNumber(row, 'checked_at_ms'),
  };
}
