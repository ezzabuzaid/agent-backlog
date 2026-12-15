import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { TemporaryFiles } from '@zukhruf/fs';
import { defaultRng } from '@zukhruf/random';
import { type Factors, SearchSpace, grid } from '@zukhruf/search-space';

import { summarize } from './analysis.ts';
import { runExperiment, weightsOf } from './experiment.ts';
import { baseline, candidateOf, round1 } from './space.ts';
import { readWorkload } from './workload.ts';

const run = promisify(execFile);
const CAPTURE = fileURLToPath(new URL('capture.ts', import.meta.url));

/** The folder of the backlog.sqlite and search.sqlite snapshots to capture and replay. */
const SNAPSHOTS = process.env['SQLITE_BENCH_SNAPSHOTS'];
const NO_SNAPSHOTS =
  SNAPSHOTS === undefined &&
  'SQLITE_BENCH_SNAPSHOTS names no folder of backlog.sqlite and search.sqlite snapshots';

/** Every command weighs the same. */
const WEIGHTS = weightsOf({
  show: 1,
  list: 1,
  'list --search': 1,
  ready: 1,
  decisions: 1,
  add: 1,
  update: 1,
  done: 1,
});

/** Captures `calls` of each command on a copy of the backlog snapshot into `folder/out`, and reads it back. */
async function capture(snapshots: string, folder: string, calls: number) {
  const backlog = join(folder, 'backlog.sqlite');
  await copyFile(join(snapshots, 'backlog.sqlite'), backlog);
  const out = join(folder, 'out');
  await run(
    process.execPath,
    [
      '--conditions=@agent-backlog/source',
      CAPTURE,
      ...['--backlog', backlog, '--search', join(snapshots, 'search.sqlite')],
      ...['--out', out, '--calls', String(calls), '--seed', '1'],
    ],
    { timeout: 120_000 },
  );
  return {
    workload: await readWorkload(out),
    snapshots: {
      backlog: join(snapshots, 'backlog.sqlite'),
      search: join(snapshots, 'search.sqlite'),
    },
  };
}

/** The baseline's settings with one script of extra DDL per level. */
function baselineWith(...scripts: [string, ...string[]]) {
  const factors: Record<string, Factors[string]> = {};
  for (const [name, levels] of Object.entries(round1.factors)) {
    factors[name] = [levels[0]];
  }
  const [first, ...rest] = scripts;
  factors['ddl'] = [
    { value: first, source: 'test' },
    ...rest.map((value) => ({ value, source: 'test' })),
  ];
  return [...grid(new SearchSpace<Factors>(factors))].map(candidateOf);
}

test(
  'the baseline replays the whole capture with no mismatch',
  { skip: NO_SNAPSHOTS },
  async () => {
    await using folder = await new TemporaryFiles().directory(
      'sqlite-bench-test-',
    );
    const { workload, snapshots } = await capture(
      SNAPSHOTS ?? '',
      folder.path,
      5,
    );

    const [trial] = await runExperiment({
      workload,
      snapshots,
      candidates: [baseline],
      weights: WEIGHTS,
      repeats: 2,
      random: defaultRng(1),
      log: () => undefined,
    });

    assert.equal(trial?.status, 'measured');
    assert.equal(trial.passes.length, 2);
  },
);

test(
  'two configurations that act as the baseline under other ids give a ratio interval that covers 1',
  { skip: NO_SNAPSHOTS },
  async () => {
    await using folder = await new TemporaryFiles().directory(
      'sqlite-bench-test-',
    );
    const { workload, snapshots } = await capture(
      SNAPSHOTS ?? '',
      folder.path,
      2,
    );
    const twins = baselineWith('-- A/A one', '-- A/A two');

    const trials = await runExperiment({
      workload,
      snapshots,
      candidates: [baseline, ...twins],
      weights: WEIGHTS,
      repeats: 5,
      random: defaultRng(3),
      log: () => undefined,
    });
    const summaries = summarize(trials, baseline.id, defaultRng(3));

    assert.equal(new Set([baseline, ...twins].map(({ id }) => id)).size, 3);
    for (const twin of twins) {
      const summary = summaries.find(
        ({ candidate }) => candidate.id === twin.id,
      );
      assert.equal(summary?.status, 'measured');
      const interval = summary.baseline?.interval;
      assert.ok(
        interval !== undefined && interval.low <= 1 && 1 <= interval.high,
        `the ratio interval ${JSON.stringify(interval)} covers 1`,
      );
    }
  },
);

test(
  'a DDL that changes a row a read returns is rejected at the op of that read',
  { skip: NO_SNAPSHOTS },
  async () => {
    await using folder = await new TemporaryFiles().directory(
      'sqlite-bench-test-',
    );
    const { workload, snapshots } = await capture(
      SNAPSHOTS ?? '',
      folder.path,
      1,
    );
    const read = workload.ops.find((op) =>
      op.statements.some(
        ({ sql }) => sql === 'SELECT * FROM backlog WHERE id = ?',
      ),
    );
    const id = read?.statements.find(
      ({ sql }) => sql === 'SELECT * FROM backlog WHERE id = ?',
    )?.params[0];
    assert.equal(typeof id, 'number');
    const [changed] = baselineWith(
      `UPDATE backlog_items SET title = title || ' (changed)' WHERE id = ${String(id)}`,
    );
    assert.ok(changed !== undefined);

    const trials = await runExperiment({
      workload,
      snapshots,
      candidates: [baseline, changed],
      weights: WEIGHTS,
      repeats: 2,
      random: defaultRng(1),
      log: () => undefined,
    });

    const trial = trials.find(({ candidate }) => candidate.id === changed.id);
    assert.equal(trial?.status, 'rejected');
    assert.equal(trial.mismatch.op, read?.op);
    assert.equal(trial.mismatch.sql, 'SELECT * FROM backlog WHERE id = ?');
    assert.equal(trials[0]?.status, 'measured');
  },
);
