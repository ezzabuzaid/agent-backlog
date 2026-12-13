import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { TemporaryFiles } from '@zukhruf/fs';
import { z } from 'zod';

import { COMMANDS } from './commands.ts';

const run = promisify(execFile);
const CAPTURE = fileURLToPath(new URL('capture.ts', import.meta.url));

/** The folder of the backlog.sqlite and search.sqlite snapshots to capture. */
const SNAPSHOTS = process.env['SQLITE_BENCH_SNAPSHOTS'];
const NO_SNAPSHOTS =
  SNAPSHOTS === undefined &&
  'SQLITE_BENCH_SNAPSHOTS names no folder of backlog.sqlite and search.sqlite snapshots';

const Line = z.object({
  op: z.number(),
  command: z.string(),
  database: z.string(),
  sql: z.string(),
  params: z.unknown(),
  result: z.unknown(),
});

const Oracle = z.object({
  ops: z.array(
    z.object({
      op: z.number(),
      command: z.string(),
      results: z.array(z.unknown()),
    }),
  ),
});

/** Captures a copy of the backlog snapshot, two calls of each command, into `folder/out`. */
async function capture(snapshots: string, folder: string, seed: number) {
  const backlog = join(folder, 'backlog.sqlite');
  await copyFile(join(snapshots, 'backlog.sqlite'), backlog);
  const out = join(folder, 'out');
  await run(
    process.execPath,
    [
      '--conditions=@agent-backlog/source',
      CAPTURE,
      ...['--backlog', backlog, '--search', join(snapshots, 'search.sqlite')],
      ...['--out', out, '--calls', '2', '--seed', String(seed)],
    ],
    { timeout: 120_000 },
  );
  const workload = await readFile(join(out, 'workload.jsonl'), 'utf8');
  return {
    workload,
    lines: workload
      .trimEnd()
      .split('\n')
      .map((line) => Line.parse(JSON.parse(line))),
    oracle: Oracle.parse(
      JSON.parse(await readFile(join(out, 'oracle.json'), 'utf8')),
    ),
  };
}

test(
  'each command gives ops, each op gives statements, and the oracle answers each op',
  { skip: NO_SNAPSHOTS },
  async () => {
    await using folder = await new TemporaryFiles().directory(
      'sqlite-bench-test-',
    );

    const { lines, oracle } = await capture(SNAPSHOTS ?? '', folder.path, 7);

    assert.deepEqual(
      [...new Set(oracle.ops.map(({ command }) => command))],
      [...COMMANDS],
    );
    assert.deepEqual(
      [...new Set(lines.map(({ op }) => op))],
      oracle.ops.map(({ op }) => op),
    );
    for (const { op, command, results } of oracle.ops) {
      const statements = lines.filter((line) => line.op === op);
      assert.ok(statements.length > 0, `op ${op} (${command}) has statements`);
      assert.ok(statements.every((line) => line.command === command));
      assert.deepEqual(
        results,
        statements.map(({ result }) => result),
        `the oracle holds the results of op ${op}`,
      );
    }
  },
);

test(
  'the same seed twice gives the same statements and results',
  { skip: NO_SNAPSHOTS },
  async () => {
    const temporary = new TemporaryFiles();
    await using first = await temporary.directory('sqlite-bench-test-');
    await using second = await temporary.directory('sqlite-bench-test-');

    const one = await capture(SNAPSHOTS ?? '', first.path, 11);
    const two = await capture(SNAPSHOTS ?? '', second.path, 11);

    assert.equal(one.workload, two.workload);
    assert.deepEqual(one.oracle, two.oracle);
  },
);
