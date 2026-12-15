import { copyFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { DatabaseSync, StatementSync } from 'node:sqlite';

import { TemporaryFiles } from '@zukhruf/fs';
import { open } from '@zukhruf/sqlite-open';
import { install } from '@zukhruf/vectors/sqlite';

import { freezeClock } from './clock.ts';
import { encode } from './codec.ts';
import type { Command } from './commands.ts';
import type { Settings } from './space.ts';
import { type Outcome, failure } from './trace.ts';
import type { ReplayOp, ReplayStatement, Workload } from './workload.ts';

/** The first statement of a pass whose outcome differs from the oracle's. */
export class OracleMismatch extends Error {
  override name = 'OracleMismatch';
  readonly op: number;
  readonly command: Command;
  readonly sql: string;
  readonly expected: string;
  readonly actual: string;

  constructor(
    op: number,
    command: Command,
    sql: string,
    expected: string,
    actual: string,
  ) {
    super(
      `Op ${op} (${command}) gave ${actual} where the oracle holds ${expected}: ${sql}`,
    );
    this.op = op;
    this.command = command;
    this.sql = sql;
    this.expected = expected;
    this.actual = actual;
  }
}

/** The files of one pass: the backlog at the configuration's page size, and the search index. */
export interface PassFiles {
  readonly backlog: string;
  readonly search: string;
}

/**
 * One pass: a fresh copy of the backlog, then every op of the workload in
 * order, on connections opened as the app opens them. Gives the time of each
 * op in ms, in workload order. The timer runs around an op's statements only:
 * opening, setting and closing a connection, and comparing the outcomes with
 * the oracle, happen outside it. Throws OracleMismatch at the first outcome
 * that differs.
 */
export async function replayPass(
  workload: Workload,
  files: PassFiles,
  settings: Settings,
): Promise<number[]> {
  await using folder = await new TemporaryFiles().directory(
    'sqlite-bench-pass-',
  );
  const backlog = join(folder.path, 'backlog.sqlite');
  await copyFile(files.backlog, backlog);
  {
    // Every configuration runs this step, an empty script too, so every pass
    // starts from a file that open() has already moved to WAL.
    using database = open(backlog);
    database.exec(settings.ddl);
  }

  const lastOp = lastOpOfEachConnection(workload);
  const connections = new Map<number, PassConnection>();
  try {
    return workload.ops.map((op) => {
      for (const { database, connection } of op.statements) {
        if (connections.has(connection)) continue;
        connections.set(
          connection,
          new PassConnection(
            connect(database, { backlog, search: files.search }, workload),
            settings,
          ),
        );
      }
      const outcomes: Outcome[] = [];
      const started = performance.now();
      for (const statement of op.statements) {
        const connection = connections.get(statement.connection);
        if (connection === undefined)
          throw new Error(
            `Op ${op.op} ran on connection ${statement.connection}, which the pass did not open.`,
          );
        outcomes.push(connection.replay(statement));
      }
      const ms = performance.now() - started;
      for (const [number, connection] of connections) {
        if (lastOp.get(number) !== op.op) continue;
        connection.close();
        connections.delete(number);
      }
      check(op, outcomes);
      return ms;
    });
  } finally {
    for (const connection of connections.values()) connection.close();
  }
}

/** Opens a connection to one of the app's databases as the app does, with the functions the app installs. */
function connect(
  database: ReplayStatement['database'],
  files: PassFiles,
  workload: Workload,
): DatabaseSync {
  switch (database) {
    case 'backlog': {
      // BacklogRepository's open (backlog-store backlog-repository.ts), and
      // the capture's frozen clock.
      const connection = open(files.backlog);
      freezeClock(connection, workload.nowMs);
      return connection;
    }
    case 'search': {
      // commands.ts keywords: read-only, then searchRetrievers installs the
      // vector distance functions (packages/search search-retrievers.ts).
      const connection = open(files.search, { readOnly: true });
      install(connection);
      return connection;
    }
    case 'memory':
      // The blank database of @zukhruf/schema-drift's declarations.
      return open(':memory:');
  }
}

/** A connection of a pass and its statements, under one configuration's settings. */
class PassConnection {
  readonly #database: DatabaseSync;
  readonly #reuse: boolean;
  readonly #statements = new Map<string, StatementSync>();

  constructor(database: DatabaseSync, settings: Settings) {
    this.#database = database;
    this.#reuse = settings.statements === 'reused';
    database.exec(`PRAGMA cache_size = ${settings.cacheSize}`);
    database.exec(`PRAGMA mmap_size = ${settings.mmapSize}`);
    database.exec(`PRAGMA temp_store = ${settings.tempStore.toUpperCase()}`);
  }

  /** Runs one statement as the capture saw it run, and gives its outcome. */
  replay(statement: ReplayStatement): Outcome {
    try {
      switch (statement.method) {
        case 'exec':
          this.#database.exec(statement.sql);
          return { executed: true };
        case 'prepare':
          // The capture records a prepare only when it fails.
          this.#database.prepare(statement.sql);
          return { executed: true };
        case 'run': {
          const { changes, lastInsertRowid } = this.#prepared(statement).run(
            ...statement.params,
          );
          return { changes, lastInsertRowid };
        }
        case 'all':
          return { rows: this.#prepared(statement).all(...statement.params) };
        case 'get':
          return {
            row: this.#prepared(statement).get(...statement.params) ?? null,
          };
        case 'iterate':
          return {
            rows: [...this.#prepared(statement).iterate(...statement.params)],
          };
      }
    } catch (error) {
      return failure(error);
    }
  }

  close(): void {
    this.#database.close();
  }

  #prepared(statement: ReplayStatement): StatementSync {
    let prepared = this.#reuse
      ? this.#statements.get(statement.sql)
      : undefined;
    if (prepared === undefined) {
      prepared = this.#database.prepare(statement.sql);
      if (this.#reuse) this.#statements.set(statement.sql, prepared);
    }
    prepared.setReturnArrays(statement.returnArrays);
    prepared.setReadBigInts(statement.readBigInts);
    return prepared;
  }
}

/** The op after which no statement uses each connection, so the pass closes it there, as the app does. */
function lastOpOfEachConnection(workload: Workload): Map<number, number> {
  const last = new Map<number, number>();
  for (const op of workload.ops) {
    for (const { connection } of op.statements) last.set(connection, op.op);
  }
  return last;
}

function check(op: ReplayOp, outcomes: readonly Outcome[]): void {
  for (const [index, statement] of op.statements.entries()) {
    const actual = encode(outcomes[index]);
    if (actual !== statement.expected) {
      throw new OracleMismatch(
        op.op,
        op.command,
        statement.sql,
        statement.expected,
        actual,
      );
    }
  }
}
