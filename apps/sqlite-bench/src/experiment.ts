import { copyFile } from 'node:fs/promises';
import { loadavg } from 'node:os';
import { join } from 'node:path';

import { TemporaryFiles } from '@zukhruf/fs';
import type { Generator } from '@zukhruf/random';
import { RollbackJournal, open } from '@zukhruf/sqlite-open';

import { COMMANDS, type Command } from './commands.ts';
import { OracleMismatch, type PassFiles, replayPass } from './replay.ts';
import type { Candidate, Settings } from './space.ts';
import type { Workload } from './workload.ts';

/** The share of each command in the response; the shares sum to 1. */
export type Weights = ReadonlyMap<Command, number>;

/** One recorded pass of a configuration. */
export interface Pass {
  /** The pass's place in the run's shuffled order, from 1. */
  readonly order: number;
  readonly repeat: number;
  /** Sum over the commands of weight × the mean ms of the command's ops. */
  readonly response: number;
  /** The mean ms of the ops of each command. */
  readonly commandMs: ReadonlyMap<Command, number>;
  /** The 1-minute load average when the pass ended. */
  readonly loadAverage: number;
}

/** What a run learned of one configuration: its passes, or the statement that rejected it. */
export type Trial =
  | {
      readonly status: 'measured';
      readonly candidate: Candidate;
      readonly passes: readonly Pass[];
    }
  | {
      readonly status: 'rejected';
      readonly candidate: Candidate;
      readonly mismatch: Mismatch;
    };

export interface Mismatch {
  readonly op: number;
  readonly command: Command;
  readonly sql: string;
  readonly expected: string;
  readonly actual: string;
}

/** The weights of the commands from a count of their calls: each count over the sum. */
export function weightsOf(
  counts: Readonly<Partial<Record<string, number>>>,
): Weights {
  const total = COMMANDS.reduce(
    (sum, command) => sum + (counts[command] ?? 0),
    0,
  );
  if (total === 0) throw new Error('The weights count no call of a command.');
  return new Map(
    COMMANDS.map((command) => [command, (counts[command] ?? 0) / total]),
  );
}

/**
 * Runs each configuration by Fisher's rules: one warm-up pass each, not
 * recorded, then `repeats` passes of each in one order that a generator
 * seeded once shuffles over (configuration × repeat), so drift in the
 * machine spreads over every configuration. A configuration whose pass gives
 * an outcome the oracle does not hold is rejected and runs no more.
 */
export async function runExperiment(options: {
  readonly workload: Workload;
  /** The backlog snapshot, rebuilt once for each page size, and the search index, read-only. */
  readonly snapshots: PassFiles;
  readonly candidates: readonly Candidate[];
  readonly weights: Weights;
  readonly repeats: number;
  readonly random: Generator;
  readonly log: (line: string) => void;
}): Promise<Trial[]> {
  const { workload, candidates, weights, repeats, random, log } = options;
  // A paired permutation test needs two pairs or more.
  if (!Number.isSafeInteger(repeats) || repeats < 2) {
    throw new RangeError(
      `repeats is a whole number of 2 or more, not ${repeats}`,
    );
  }
  for (const command of COMMANDS) {
    if (
      (weights.get(command) ?? 0) > 0 &&
      !workload.ops.some((op) => op.command === command)
    ) {
      throw new Error(
        `The weights count ${command}, which the workload never runs.`,
      );
    }
  }
  await using cache = await new TemporaryFiles().directory(
    'sqlite-bench-pages-',
  );
  const backlogs = new Map<number, Promise<string>>();
  const filesOf = (settings: Settings): Promise<PassFiles> => {
    let backlog = backlogs.get(settings.pageSize);
    if (backlog === undefined) {
      backlog = rebuild(
        options.snapshots.backlog,
        settings.pageSize,
        cache.path,
      );
      backlogs.set(settings.pageSize, backlog);
    }
    return backlog.then((file) => ({
      backlog: file,
      search: options.snapshots.search,
    }));
  };

  const rejected = new Map<string, Mismatch>();
  const passes = new Map<string, Pass[]>(candidates.map(({ id }) => [id, []]));
  const pass = async (candidate: Candidate): Promise<number[] | undefined> => {
    try {
      return await replayPass(
        workload,
        await filesOf(candidate.settings),
        candidate.settings,
      );
    } catch (error) {
      if (!(error instanceof OracleMismatch)) throw error;
      const { op, command, sql, expected, actual } = error;
      rejected.set(candidate.id, { op, command, sql, expected, actual });
      log(
        `rejected ${candidate.id.slice(0, 12)}: ${error.message.slice(0, 400)}`,
      );
      return undefined;
    }
  };

  for (const candidate of candidates) await pass(candidate);

  const schedule = candidates
    .filter(({ id }) => !rejected.has(id))
    .flatMap((candidate) =>
      Array.from({ length: repeats }, (_, repeat) => ({
        candidate,
        repeat: repeat + 1,
      })),
    );
  random.shuffle(schedule);
  for (const [index, { candidate, repeat }] of schedule.entries()) {
    if (rejected.has(candidate.id)) continue;
    const opMs = await pass(candidate);
    if (opMs === undefined) continue;
    const commandMs = commandMeans(workload, opMs);
    const response = COMMANDS.reduce(
      (sum, command) =>
        sum + (weights.get(command) ?? 0) * (commandMs.get(command) ?? 0),
      0,
    );
    const [loadAverage = Number.NaN] = loadavg();
    passes.get(candidate.id)?.push({
      order: index + 1,
      repeat,
      response,
      commandMs,
      loadAverage,
    });
    log(
      `${index + 1}/${schedule.length} ${candidate.id.slice(0, 12)} repeat ${repeat}: ${response.toFixed(3)} ms, load ${loadAverage.toFixed(2)}`,
    );
  }

  return candidates.map((candidate) => {
    const mismatch = rejected.get(candidate.id);
    if (mismatch !== undefined)
      return { status: 'rejected', candidate, mismatch };
    return {
      status: 'measured',
      candidate,
      passes: (passes.get(candidate.id) ?? []).toSorted(
        (a, b) => a.repeat - b.repeat,
      ),
    };
  });
}

/** The mean ms of the ops of each command; a command with no op takes 0, and weighs 0. */
function commandMeans(
  workload: Workload,
  opMs: readonly number[],
): Map<Command, number> {
  const sums = new Map<Command, { ms: number; ops: number }>();
  for (const [index, op] of workload.ops.entries()) {
    const sum = sums.get(op.command) ?? { ms: 0, ops: 0 };
    sums.set(op.command, { ms: sum.ms + (opMs[index] ?? 0), ops: sum.ops + 1 });
  }
  return new Map(
    COMMANDS.map((command) => {
      const sum = sums.get(command);
      return [command, sum === undefined ? 0 : sum.ms / sum.ops];
    }),
  );
}

/**
 * A copy of the backlog snapshot at one page size. The page size of a
 * database changes only with a VACUUM, and not in WAL mode, so the copy is
 * opened with a rollback journal. Every page size is rebuilt, the snapshot's
 * own too, so each level of the factor reads a file that one VACUUM laid out.
 */
async function rebuild(
  snapshot: string,
  pageSize: number,
  folder: string,
): Promise<string> {
  const file = join(folder, `backlog-${pageSize}.sqlite`);
  await copyFile(snapshot, file);
  using database = open(file, { journal: new RollbackJournal() });
  database.exec(`PRAGMA page_size = ${pageSize}`);
  database.exec('VACUUM');
  const row = database.prepare('PRAGMA page_size').get();
  if (row?.['page_size'] !== pageSize) {
    throw new Error(
      `The rebuilt backlog has the page size ${String(row?.['page_size'])}, not ${pageSize}.`,
    );
  }
  return file;
}
