import { mkdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { defaultRng } from '@zukhruf/random';
import { type Factors, type SearchSpace, grid } from '@zukhruf/search-space';
import { z } from 'zod';

import { summarize } from './analysis.ts';
import { runExperiment, weightsOf } from './experiment.ts';
import { writeResults } from './report.ts';
import {
  type Candidate,
  baseline,
  candidateOf,
  readSpace,
  round1,
} from './space.ts';
import { readWorkload } from './workload.ts';

const USAGE =
  'Usage: bench.ts --capture <dir> --backlog <backlog.sqlite> --search <search.sqlite> --weights <weights.json> [--space round1|<space.json>] [--ids <id>,…] [--repeats 10] [--seed 1] [--out out]';

const { values } = parseArgs({
  options: {
    /** The folder of workload.jsonl and oracle.json that capture.ts wrote. */
    capture: { type: 'string' },
    /** The backlog snapshot the capture ran on; each pass writes a copy. */
    backlog: { type: 'string' },
    /** The search index snapshot, opened read-only. */
    search: { type: 'string' },
    /** The weights.json that weights.ts wrote. */
    weights: { type: 'string' },
    space: { type: 'string', default: 'round1' },
    /** Configuration ids, or their first characters, to run; default every one. */
    ids: { type: 'string' },
    /**
     * The exact paired permutation's smallest p is 2 / 2^repeats. With 7 that
     * is 2/128, which Holm's correction cannot bring under 0.05 at 4 or more
     * configurations; 10 gives 2/1024.
     */
    repeats: { type: 'string', default: '10' },
    seed: { type: 'string', default: '1' },
    out: { type: 'string', default: 'out' },
  },
});
if (
  values.capture === undefined ||
  values.backlog === undefined ||
  values.search === undefined ||
  values.weights === undefined
) {
  throw new Error(USAGE);
}
const repeats = Number(values.repeats);
const seed = Number(values.seed);
if (!Number.isSafeInteger(repeats) || repeats < 2) {
  throw new Error(
    `--repeats takes a whole number of 2 or more; got ${values.repeats}`,
  );
}
if (!Number.isSafeInteger(seed) || seed < 0) {
  throw new Error(`--seed takes a whole number; got ${values.seed}`);
}

const space: SearchSpace<Factors> =
  values.space === 'round1' ? round1 : await readSpace(resolve(values.space));
const candidates = selected(space, values.ids);
const { counts } = z
  .object({ counts: z.record(z.string(), z.number()) })
  .parse(JSON.parse(await readFile(resolve(values.weights), 'utf8')));
const workload = await readWorkload(resolve(values.capture));
const random = defaultRng(seed);
const startedAt = new Date();

console.error(
  `${candidates.length} configurations × (1 warm-up + ${repeats} repeats), ${workload.ops.length} ops each`,
);
const trials = await runExperiment({
  workload,
  snapshots: {
    backlog: resolve(values.backlog),
    search: resolve(values.search),
  },
  candidates,
  weights: weightsOf(counts),
  repeats,
  random,
  log: (line) => console.error(line),
});
const summaries = summarize(trials, baseline.id, random);
const out = resolve(values.out);
await mkdir(out, { recursive: true });
const table = await writeResults(out, summaries, baseline.settings, {
  startedAt: startedAt.toISOString(),
  seed,
  repeats,
  capture: resolve(values.capture),
});
console.log(table);
console.error(
  `${((Date.now() - startedAt.getTime()) / 1000).toFixed(1)} s; results in ${out}`,
);

/**
 * The configurations of the space that `ids` names, each by its id or the
 * start of it, or all of them; and the baseline, the control of every run.
 */
function selected(
  space: SearchSpace<Factors>,
  ids: string | undefined,
): Candidate[] {
  const all = [...grid(space)].map(candidateOf);
  const chosen =
    ids === undefined
      ? all
      : ids.split(',').map((prefix) => {
          const matches = all.filter(({ id }) => id.startsWith(prefix));
          if (matches.length !== 1 || matches[0] === undefined) {
            throw new Error(
              `--ids ${prefix} names ${matches.length} configurations of the space, not 1.`,
            );
          }
          return matches[0];
        });
  return [baseline, ...chosen.filter(({ id }) => id !== baseline.id)];
}
