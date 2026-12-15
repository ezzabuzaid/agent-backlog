import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { SQLInputValue } from 'node:sqlite';

import { z } from 'zod';

import { decode, encode } from './codec.ts';
import { COMMANDS, type Command } from './commands.ts';
import type { DatabaseName, Method } from './trace.ts';

/** One captured statement, ready to replay, with the outcome the oracle holds. */
export interface ReplayStatement {
  readonly database: DatabaseName;
  /** The capture's number of the connection that ran it. */
  readonly connection: number;
  readonly method: Method;
  readonly sql: string;
  readonly params: readonly SQLInputValue[];
  /**
   * The statement's row shape. The trace does not record its setters, so the
   * oracle's rows give it: a row read as an array, or an integer read as a
   * BigInt, can only come from that setting, and a result with neither reads
   * the same under both.
   */
  readonly returnArrays: boolean;
  readonly readBigInts: boolean;
  /** The oracle's outcome, as encode writes it. */
  readonly expected: string;
}

/** One command call of the capture and its statements, in order. */
export interface ReplayOp {
  readonly op: number;
  readonly command: Command;
  readonly statements: readonly ReplayStatement[];
}

export interface Workload {
  /** The frozen database clock of the capture. */
  readonly nowMs: number;
  readonly ops: readonly ReplayOp[];
}

const Line = z.object({
  op: z.number(),
  command: z.enum(COMMANDS),
  database: z.enum(['backlog', 'search', 'memory']),
  connection: z.number({
    error:
      'The workload names no connection: capture it again with this capture.ts.',
  }),
  method: z.enum(['exec', 'prepare', 'run', 'all', 'get', 'iterate']),
  sql: z.string(),
});

/** A positional parameter, as node:sqlite binds it; the workload has no named ones. */
const Param = z.union([
  z.null(),
  z.number(),
  z.bigint(),
  z.string(),
  z.instanceof(Uint8Array),
]);

const Oracle = z.object({
  clock: z.object({ unixepochMs: z.number() }),
  ops: z.array(
    z.object({
      op: z.number(),
      command: z.enum(COMMANDS),
      results: z.array(z.unknown()),
    }),
  ),
});

/** The statements of `workload.jsonl` and the outcomes of `oracle.json` in a capture folder. */
export async function readWorkload(folder: string): Promise<Workload> {
  const [lines, oracleText] = await Promise.all([
    readFile(join(folder, 'workload.jsonl'), 'utf8'),
    readFile(join(folder, 'oracle.json'), 'utf8'),
  ]);
  const oracle = Oracle.parse(JSON.parse(oracleText));
  const statements = lines
    .trimEnd()
    .split('\n')
    .map((text) => {
      const line = Line.parse(JSON.parse(text));
      const { params } = z
        .object({ params: z.array(Param) })
        .parse(decode(text));
      return { ...line, params };
    });
  const ops = oracle.ops.map(({ op, command, results }) => {
    const own = statements.filter((statement) => statement.op === op);
    if (own.length !== results.length) {
      throw new Error(
        `Op ${op} has ${own.length} statements in workload.jsonl and ${results.length} results in oracle.json.`,
      );
    }
    return {
      op,
      command,
      statements: own.map((statement, index) => {
        const result = results[index];
        return {
          database: statement.database,
          connection: statement.connection,
          method: statement.method,
          sql: statement.sql,
          params: statement.params,
          returnArrays: readsArrays(result),
          readBigInts: JSON.stringify(result).includes('"$bigint"'),
          expected: encode(result),
        };
      }),
    };
  });
  if (
    ops.reduce((sum, op) => sum + op.statements.length, 0) !== statements.length
  ) {
    throw new Error(
      'workload.jsonl holds statements of an op that oracle.json does not list.',
    );
  }
  return { nowMs: oracle.clock.unixepochMs, ops };
}

function readsArrays(result: unknown): boolean {
  if (typeof result !== 'object' || result === null) return false;
  if ('rows' in result && Array.isArray(result.rows)) {
    return result.rows.some((row) => Array.isArray(row));
  }
  return 'row' in result && Array.isArray(result.row);
}
