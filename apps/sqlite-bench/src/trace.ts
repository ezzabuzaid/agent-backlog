import { AsyncLocalStorage } from 'node:async_hooks';
import { DatabaseSync, StatementSync } from 'node:sqlite';

/**
 * The two files of agent-backlog, the backlog and its search index, and the
 * in-memory databases that a library opens for itself (elt's schema
 * declarations build one each time the search's tables are declared).
 */
export type DatabaseName = 'backlog' | 'search' | 'memory';

/** What one statement gave back: its rows, its row, its changes or nothing. */
export type Outcome =
  | { readonly rows: readonly unknown[] }
  | { readonly row: unknown }
  | {
      readonly changes: number | bigint;
      readonly lastInsertRowid: number | bigint;
    }
  | { readonly executed: true }
  | { readonly error: { readonly message: string; readonly errcode: unknown } };

/** How the statement reached SQLite. A prepare is recorded only when it fails. */
export type Method = 'exec' | 'prepare' | 'run' | 'all' | 'get' | 'iterate';

/** One statement that reached SQLite while a call ran. */
export interface TracedStatement<Call> {
  readonly call: Call;
  readonly database: DatabaseName;
  readonly method: Method;
  readonly sql: string;
  readonly params: readonly unknown[];
  outcome: Outcome;
}

/**
 * Records every statement that reaches SQLite through node:sqlite, in order,
 * by wrapping DatabaseSync's prepare and exec and StatementSync's run, all,
 * get and iterate. Disposing it puts the originals back. `connected` runs once
 * per connection, before its first statement.
 */
export class SqliteTrace<Call> implements Disposable {
  readonly statements: TracedStatement<Call>[] = [];
  readonly #calls = new AsyncLocalStorage<Call>();
  readonly #restore: (() => void)[] = [];
  readonly #databases = new WeakMap<DatabaseSync, DatabaseName>();
  readonly #statements = new WeakMap<StatementSync, DatabaseName>();

  constructor(options: {
    /** The file a connection reads, by its path. */
    readonly nameOf: (database: DatabaseSync) => DatabaseName;
    readonly connected: (database: DatabaseSync, name: DatabaseName) => void;
  }) {
    const nameOf = (database: DatabaseSync): DatabaseName => {
      const known = this.#databases.get(database);
      if (known !== undefined) return known;
      const name = options.nameOf(database);
      this.#databases.set(database, name);
      options.connected(database, name);
      return name;
    };
    const record = (
      database: DatabaseName,
      method: Method,
      sql: string,
      params: readonly unknown[],
    ) => this.#record(database, method, sql, params);
    const entryOf = (
      statement: StatementSync,
      method: Method,
      params: readonly unknown[],
    ) => this.#entryOf(statement, method, params);
    const remember = (statement: StatementSync, database: DatabaseName) =>
      this.#statements.set(statement, database);

    const { prepare, exec } = DatabaseSync.prototype;
    this.#replace(DatabaseSync.prototype, {
      prepare(this: DatabaseSync, ...args: Parameters<typeof prepare>) {
        const database = nameOf(this);
        try {
          const statement = prepare.apply(this, args);
          remember(statement, database);
          return statement;
        } catch (error) {
          record(database, 'prepare', args[0], []).outcome = failure(error);
          throw error;
        }
      },
      exec(this: DatabaseSync, sql: string) {
        const entry = record(nameOf(this), 'exec', sql, []);
        try {
          exec.call(this, sql);
          entry.outcome = { executed: true };
        } catch (error) {
          entry.outcome = failure(error);
          throw error;
        }
      },
    });

    const { run, all, get, iterate } = StatementSync.prototype;
    const traced = <A extends unknown[], R>(
      method: Method,
      original: (this: StatementSync, ...params: A) => R,
      outcome: (result: R) => Outcome,
    ) =>
      function (this: StatementSync, ...params: A): R {
        const entry = entryOf(this, method, params);
        try {
          const result = original.apply(this, params);
          entry.outcome = outcome(result);
          return result;
        } catch (error) {
          entry.outcome = failure(error);
          throw error;
        }
      };
    this.#replace(StatementSync.prototype, {
      run: traced('run', run, ({ changes, lastInsertRowid }) => ({
        changes,
        lastInsertRowid,
      })),
      all: traced('all', all, (rows) => ({ rows: structuredClone(rows) })),
      get: traced('get', get, (row) => ({
        row: structuredClone(row) ?? null,
      })),
      // The rows of an iterator are recorded as the caller reads them.
      iterate: traced('iterate', iterate, (iterator) => {
        const rows: unknown[] = [];
        const read = iterator.next.bind(iterator);
        Object.assign(iterator, {
          next: () => {
            const step = read();
            if (step.done !== true) rows.push(structuredClone(step.value));
            return step;
          },
        });
        return { rows };
      }),
    });
  }

  /** Runs one call, so each statement it sends is recorded as this call's. */
  async during<T>(call: Call, run: () => Promise<T>): Promise<T> {
    return await this.#calls.run(call, run);
  }

  [Symbol.dispose](): void {
    for (const restore of this.#restore.reverse()) restore();
  }

  /** Puts the methods on the prototype, and keeps its own to put back. */
  #replace(prototype: object, methods: Record<string, unknown>): void {
    const originals = Object.fromEntries(
      Object.keys(methods).map((name) => {
        const original: unknown = Reflect.get(prototype, name);
        return [name, original];
      }),
    );
    Object.assign(prototype, methods);
    this.#restore.push(() => Object.assign(prototype, originals));
  }

  #entryOf(
    statement: StatementSync,
    method: Method,
    params: readonly unknown[],
  ): TracedStatement<Call> {
    const database = this.#statements.get(statement);
    if (database === undefined) {
      throw new Error(
        `A statement prepared before the trace ran: ${statement.sourceSQL}`,
      );
    }
    return this.#record(database, method, statement.sourceSQL, params);
  }

  #record(
    database: DatabaseName,
    method: Method,
    sql: string,
    params: readonly unknown[],
  ): TracedStatement<Call> {
    const call = this.#calls.getStore();
    if (call === undefined) {
      throw new Error(`A statement ran outside a traced call: ${sql}`);
    }
    const entry: TracedStatement<Call> = {
      call,
      database,
      method,
      sql,
      params: structuredClone(params),
      outcome: { executed: true },
    };
    this.statements.push(entry);
    return entry;
  }
}

function failure(error: unknown): Outcome {
  return {
    error: {
      message: Error.isError(error) ? error.message : String(error),
      errcode:
        Error.isError(error) && 'errcode' in error ? error.errcode : undefined,
    },
  };
}
