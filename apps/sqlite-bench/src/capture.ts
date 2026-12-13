import { constants } from 'node:fs';
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';

import { TemporaryFiles } from '@zukhruf/fs';

import { COMMANDS, type Command, runCall } from './commands.ts';
import { planCapture } from './sample.ts';
import { type DatabaseName, SqliteTrace } from './trace.ts';

/** One command call of the capture: its op id and its command. */
interface Op {
  readonly op: number;
  readonly command: Command;
}

/** The session of each write the capture makes. */
const SESSION = 'sqlite-bench';

const { values } = parseArgs({
  options: {
    /** The backlog snapshot; the capture writes only a copy of it. */
    backlog: { type: 'string' },
    /** The search index snapshot, opened read-only. */
    search: { type: 'string' },
    out: { type: 'string', default: 'out' },
    calls: { type: 'string', default: '5' },
    seed: { type: 'string', default: '1' },
  },
});
if (values.backlog === undefined || values.search === undefined) {
  throw new Error(
    'Usage: capture.ts --backlog <backlog.sqlite> --search <search.sqlite> [--out out] [--calls 5] [--seed 1]',
  );
}
const calls = Number(values.calls);
const seed = Number(values.seed);
if (!Number.isSafeInteger(calls) || calls <= 0) {
  throw new Error(`--calls takes a positive whole number; got ${values.calls}`);
}
if (!Number.isSafeInteger(seed) || seed < 0) {
  throw new Error(`--seed takes a whole number; got ${values.seed}`);
}

const searchFile = resolve(values.search);
// The capture writes a copy; the snapshot stays as it is.
await using work = await new TemporaryFiles().directory('sqlite-bench-');
{
  const backlogFile = join(work.path, 'backlog.sqlite');
  await copyFile(resolve(values.backlog), backlogFile, constants.COPYFILE_EXCL);
  const plan = planCapture(backlogFile, { calls, seed });

  using trace = new SqliteTrace<Op>({
    nameOf: (database) => nameOf(database, { backlogFile, searchFile }),
    connected: (database, name) => {
      if (name === 'backlog') freezeClock(database, plan.nowMs);
    },
  });
  for (const [index, call] of plan.calls.entries()) {
    await trace.during({ op: index + 1, command: call.command }, () =>
      runCall(call, {
        backlogDirectory: work.path,
        searchFile,
        session: SESSION,
      }),
    );
  }
  const checked = trace.statements.find(({ sql }) =>
    /\bINSERT INTO (?:published|clean)_checks\b/.test(sql),
  );
  if (checked !== undefined) {
    throw new Error(
      `Op ${checked.call.op} (${checked.call.command}) ran an npm or Git check: a condition was stale at the frozen clock.`,
    );
  }

  const out = resolve(values.out);
  await mkdir(out, { recursive: true });
  const lines = trace.statements.map(
    ({ call, database, method, sql, params, outcome }) =>
      `${encode({ op: call.op, command: call.command, database, method, sql, params, result: outcome })}\n`,
  );
  await writeFile(join(out, 'workload.jsonl'), lines.join(''));
  const ops = plan.calls.map((call, index) => ({
    op: index + 1,
    command: call.command,
    call,
    results: trace.statements
      .filter((statement) => statement.call.op === index + 1)
      .map(({ outcome }) => outcome),
  }));
  await writeFile(
    join(out, 'oracle.json'),
    `${encode({ seed, calls, clock: { unixepochMs: plan.nowMs }, ops }, 2)}\n`,
  );

  const counts = COMMANDS.map((command) => {
    const own = ops.filter((op) => op.command === command);
    return {
      command,
      ops: own.length,
      statements: own.reduce((sum, op) => sum + op.results.length, 0),
    };
  });
  console.table(counts);
  console.log(`${trace.statements.length} statements in ${out}`);
}

function nameOf(
  database: DatabaseSync,
  files: { readonly backlogFile: string; readonly searchFile: string },
): DatabaseName {
  const location = database.location();
  if (location === files.backlogFile) return 'backlog';
  if (location === files.searchFile) return 'search';
  if (location === null) return 'memory';
  throw new Error(`The capture opened an unknown database: ${location}`);
}

/**
 * Freezes the database clock, the clock of every stored timestamp
 * (ConditionRepository.nowMs): agent-backlog reads it only as
 * `unixepoch('subsec')`, which this connection's own function replaces.
 */
function freezeClock(database: DatabaseSync, nowMs: number): void {
  const seconds = nowMs / 1000;
  if (Math.trunc(seconds * 1000) !== nowMs) {
    throw new Error(`${nowMs} ms has no exact unixepoch('subsec') value.`);
  }
  database.function('unixepoch', { varargs: true }, (...args) => {
    if (args.length !== 1 || args[0] !== 'subsec') {
      throw new Error(
        `The frozen clock answers only unixepoch('subsec'); got ${JSON.stringify(args)}`,
      );
    }
    return seconds;
  });
}

/** JSON with each BigInt as { $bigint } and each BLOB as { $blob } in base64. */
function encode(value: unknown, indent?: number): string {
  return JSON.stringify(
    value,
    (_key, item: unknown) => {
      if (typeof item === 'bigint') return { $bigint: item.toString() };
      if (item instanceof Uint8Array) {
        return { $blob: Buffer.from(item).toString('base64') };
      }
      return item;
    },
    indent,
  );
}
