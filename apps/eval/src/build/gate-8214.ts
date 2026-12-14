import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  JsonVerdicts,
  type RunScores,
  TrecRes,
  compareRuns,
} from '@zukhruf/evals/ranking';

import duplicateCollection from '../collections/duplicate.ts';
import duplicateSynthetic from '../evaluations/duplicate-synthetic.ts';
import similarSynthetic from '../evaluations/similar-synthetic.ts';

// #8214's synthetic gate (GATE REPLACED, 2026-12-14) and its outcome rule
// (PRE-REGISTERED), from the scores and verdicts files that capricious wrote.
// It runs nothing and writes nothing:
//
//   node --env-file=.env apps/eval/src/build/gate-8214.ts

const OUT = fileURLToPath(new URL('../../output/', import.meta.url));
const CHANGE = 'any-word-windows';
// The paired bootstrap of every capricious comparison of this root.
const TEST = { resamples: 10_000, seed: 42 } as const;
const TAU_SLACK = 0.05;
const MAX_KEYWORD_SHIFT = 2;

// The 25 systems that call no outside host (CORRECTION, #8231), in the
// synthetic evaluations' order; both declare the same ones.
const SYSTEMS = Object.keys(similarSynthetic.systems);
if (
  SYSTEMS.length !== 25 ||
  Object.keys(duplicateSynthetic.systems).join() !== SYSTEMS.join()
)
  throw new TypeError(
    `The synthetic evaluations must declare the same 25 systems; similar-synthetic: ${SYSTEMS.join(', ')}`,
  );
const KEYWORD = SYSTEMS.filter(
  (system) => system.startsWith('any-word') || system.startsWith('search'),
);
if (KEYWORD.length !== 12)
  throw new TypeError(`12 keyword systems expected: ${KEYWORD.join(', ')}`);

/** Some queries of one evaluation's scores files. */
type Part = {
  readonly evaluation: string;
  readonly keeps: (query: string) => boolean;
};

const everyQuery = () => true;
const whole = (evaluation: string): Part => ({
  evaluation,
  keeps: everyQuery,
});

// A scores file holds trec_eval -q text; TrecRes reads its per-query lines.
async function measureOf(
  file: string,
  measure: string,
): Promise<ReadonlyMap<string, number>> {
  const { scores } = new TrecRes().parse(await readFile(file, 'utf8'));
  const queries = scores.get(measure);
  if (queries === undefined) throw new TypeError(`${file} holds no ${measure}`);
  return queries;
}

/**
 * A system's value of the measure on each kept query of the parts, by
 * `<evaluation>/<query>`, so the parts pool without a clash. `folder` is
 * capricious's: the scores beside the evaluation, the coverage in unjudged/.
 */
async function pooled(
  parts: readonly Part[],
  system: string,
  measure: string,
  folder: '' | 'unjudged' = '',
): Promise<Map<string, number>> {
  const values = new Map<string, number>();
  for (const { evaluation, keeps } of parts) {
    const file = join(OUT, 'scores', evaluation, folder, `${system}.txt`);
    for (const [query, value] of await measureOf(file, measure))
      if (keeps(query)) values.set(`${evaluation}/${query}`, value);
  }
  if (values.size === 0)
    throw new RangeError(
      `${system} has no ${measure} query in ${parts.map(({ evaluation }) => evaluation).join(' + ')}`,
    );
  return values;
}

const meanOf = (values: Iterable<number>) => {
  const all = [...values];
  return all.reduce((sum, value) => sum + value, 0) / all.length;
};

/** Each system's mean of the measure over the kept queries of the parts. */
async function means(
  parts: readonly Part[],
  measure: string,
): Promise<number[]> {
  return Promise.all(
    SYSTEMS.map(async (system) =>
      meanOf((await pooled(parts, system, measure)).values()),
    ),
  );
}

/**
 * Kendall's tau-b of two paired lists, as scipy.stats.kendalltau's default:
 * (concordant - discordant) / sqrt((n0 - tiesX) (n0 - tiesY)), a pair tied in
 * both left out of both. Inline: no package of Ezz's has a Kendall (strike 1).
 */
export function kendallTauB(x: readonly number[], y: readonly number[]) {
  if (x.length !== y.length)
    throw new RangeError(`tau-b of ${x.length} and ${y.length} values`);
  let concordant = 0;
  let discordant = 0;
  let tiedXOnly = 0;
  let tiedYOnly = 0;
  for (let i = 0; i < x.length; i++)
    for (let j = i + 1; j < x.length; j++) {
      const dx = Math.sign(x[i]! - x[j]!);
      const dy = Math.sign(y[i]! - y[j]!);
      if (dx === 0 && dy === 0) continue;
      if (dx === 0) tiedXOnly++;
      else if (dy === 0) tiedYOnly++;
      else if (dx === dy) concordant++;
      else discordant++;
    }
  const untied = concordant + discordant;
  const tau =
    (concordant - discordant) /
    Math.sqrt((untied + tiedXOnly) * (untied + tiedYOnly));
  if (!Number.isFinite(tau))
    throw new RangeError('tau-b has no value: one list is all ties');
  return tau;
}

/** Each value's rank, 1 for the highest, ties given their mean rank. */
function ranks(values: readonly number[]): number[] {
  return values.map(
    (value) =>
      1 +
      values.filter((other) => other > value).length +
      (values.filter((other) => other === value).length - 1) / 2,
  );
}

// capricious's compare stage: compareRuns of @zukhruf/evals over the two runs'
// per-query scores (each verdict seeded from the test's seed and its names, as
// capricious 0.1.11 compares), and the runs' unjudged@<pool depth>.
async function realInterval(
  parts: readonly Part[],
  baseline: string,
  measure: string,
  higherIsBetter: boolean,
  depth: number,
) {
  const runs = [baseline, CHANGE];
  const scores: RunScores[] = await Promise.all(
    runs.map(async (run) => ({
      run,
      scores: new Map([[measure, await pooled(parts, run, measure)]]),
    })),
  );
  const coverageMeasure = `unjudged@${depth}`;
  const unjudged = Object.fromEntries(
    await Promise.all(
      runs.map(async (run) => [
        run,
        meanOf(
          (await pooled(parts, run, coverageMeasure, 'unjudged')).values(),
        ),
      ]),
    ),
  );
  const result = compareRuns(
    {
      comparison: `gate-8214-${measure}`,
      evaluation: parts.map(({ evaluation }) => evaluation).join('+'),
      design: {
        kind: 'many-to-one',
        baseline,
        changes: [CHANGE],
        primary: measure,
        secondaries: [],
      },
      test: TEST,
    },
    scores,
    { [measure]: { higherIsBetter } },
    { k: depth, unjudged },
  );
  if (!('verdicts' in result)) throw new TypeError('A many-to-one result');
  const [{ primary }] = result.verdicts;
  if (primary.result === 'untested')
    throw new RangeError(
      `${CHANGE} minus ${baseline} on ${measure} over the real queries is untested`,
    );
  return primary.verdict.difference;
}

/**
 * The lower end of the primary difference's interval in a verdicts file, and
 * the number of queries that the verdict tested.
 */
async function primaryOf(
  comparison: string,
  baseline: string,
  measure: string,
) {
  const file = join(OUT, 'verdicts', `${comparison}.json`);
  const result = new JsonVerdicts().parse(await readFile(file, 'utf8'));
  if (
    result.design.kind !== 'many-to-one' ||
    result.design.baseline !== baseline ||
    result.design.primary !== measure ||
    !('verdicts' in result)
  )
    throw new TypeError(
      `${file} must compare ${CHANGE} with ${baseline} on ${measure}`,
    );
  const found = result.verdicts.find(({ change }) => change === CHANGE);
  if (found === undefined) throw new TypeError(`${file} has no ${CHANGE}`);
  if (found.primary.result === 'untested')
    throw new RangeError(`${file}: ${CHANGE}'s ${measure} is untested`);
  return {
    low: found.primary.verdict.difference.low,
    queries: found.primary.verdict.tests,
  };
}

/** A job and its pre-registered non-inferiority margin. */
type Job = {
  readonly name: string;
  readonly baseline: string;
  readonly measure: string;
  readonly margin: number;
  readonly comparison: string;
};

/** A job whose synthetic set passes the gate, or is judged on fresh data. */
type GatedJob = Job & {
  readonly fresh: string;
  readonly synthetic: string;
  readonly real: readonly Part[];
  readonly halves: readonly [readonly Part[], readonly Part[]];
  readonly higherIsBetter: boolean;
  readonly depth: number;
};

// RULE AMENDED (Ezz, 2026-12-14, agent-backlog #8214): a job judged on fresh
// real data counts as not worse only with at least this many fresh queries.
const MIN_FRESH_QUERIES = 40;

async function notWorse(job: Job, comparison: string) {
  const { low } = await primaryOf(comparison, job.baseline, job.measure);
  const holds = low > -job.margin;
  console.log(
    `  not worse on ${comparison}: lower end ${low.toFixed(4)} > -${job.margin} ${holds ? 'holds' : 'fails'}`,
  );
  return holds;
}

/** A verdict on fresh real data, which decides its job: not proven below the minimum. */
async function notWorseOnFresh(job: Job, comparison: string) {
  const { low, queries } = await primaryOf(
    comparison,
    job.baseline,
    job.measure,
  );
  const holds = low > -job.margin;
  const proven = queries >= MIN_FRESH_QUERIES;
  let verdict = holds ? 'holds' : 'fails';
  if (!proven) verdict = `not proven (n < ${MIN_FRESH_QUERIES})`;
  console.log(
    `  not worse on ${comparison}: ${queries} fresh queries, lower end ${low.toFixed(4)} > -${job.margin} ${verdict}`,
  );
  return holds && proven;
}

async function gate(job: GatedJob) {
  const synthetic = [whole(job.synthetic)];
  const [syntheticMeans, realMeans, firstHalf, secondHalf] = await Promise.all(
    [synthetic, job.real, ...job.halves].map((parts) =>
      means(parts, job.measure),
    ),
  );

  const tau = kendallTauB(syntheticMeans!, realMeans!);
  const halvesTau = kendallTauB(firstHalf!, secondHalf!);
  const agrees = tau >= halvesTau - TAU_SLACK;
  console.log(
    `  (1) tau-b synthetic vs real ${tau.toFixed(3)} >= real halves ${halvesTau.toFixed(3)} - ${TAU_SLACK}: ${agrees ? 'pass' : 'fail'}`,
  );

  const at = (system: string) => SYSTEMS.indexOf(system);
  const difference =
    syntheticMeans![at(CHANGE)]! - syntheticMeans![at(job.baseline)]!;
  const interval = await realInterval(
    job.real,
    job.baseline,
    job.measure,
    job.higherIsBetter,
    job.depth,
  );
  const inside = interval.low <= difference && difference <= interval.high;
  console.log(
    `  (2) synthetic ${CHANGE} - ${job.baseline} ${difference.toFixed(4)} in real [${interval.low.toFixed(4)}, ${interval.high.toFixed(4)}]: ${inside ? 'pass' : 'fail'}`,
  );

  const syntheticRanks = ranks(syntheticMeans!);
  const realRanks = ranks(realMeans!);
  const shift = meanOf(
    KEYWORD.map(
      (system) => syntheticRanks[at(system)]! - realRanks[at(system)]!,
    ),
  );
  const steady = Math.abs(shift) <= MAX_KEYWORD_SHIFT;
  console.log(
    `  (3) keyword systems' mean rank, synthetic minus real, ${shift.toFixed(2)}, at most ${MAX_KEYWORD_SHIFT} places: ${steady ? 'pass' : 'fail'}`,
  );

  return agrees && inside && steady;
}

// Duplicate real: the pairs whose answer was filed before the query item
// (answer id < query id), the only ones the agent could have found (#8233).
const { collection } = await duplicateCollection.load();
const itemId = (id: string) => {
  if (!/^\d+$/.test(id)) throw new TypeError(`${id} is not an item id`);
  return Number(id);
};
const valid = [...collection.qrels.queries].filter((query) =>
  [...collection.qrels.case(query).expected.keys()].every(
    (answer) => itemId(answer) < itemId(query),
  ),
);
const sha256 = (text: string) =>
  createHash('sha256').update(text).digest('hex');
const halved = valid.toSorted((a, b) => {
  const [ha, hb] = [sha256(a), sha256(b)];
  if (ha < hb) return -1;
  if (ha > hb) return 1;
  return 0;
});
const firstHalf = new Set(halved.slice(0, Math.ceil(halved.length / 2)));
const validSet = new Set(valid);
const duplicatePart = (keeps: (query: string) => boolean): Part => ({
  evaluation: 'duplicate',
  keeps,
});
console.log(
  `duplicate real: ${valid.length} valid of ${collection.qrels.queries.size} pairs, halves ${firstHalf.size} and ${valid.length - firstHalf.size}`,
);

const search: Job = {
  name: 'search lookups',
  baseline: 'search',
  measure: 'S@5',
  margin: 0.03,
  comparison: 'confirm-8214-search',
};
const gated: readonly GatedJob[] = [
  {
    name: 'similar lookups',
    baseline: 'similar',
    measure: 'S@5',
    margin: 0.05,
    comparison: 'confirm-8214-similar',
    fresh: 'confirm-8214-similar-fresh',
    synthetic: 'similar-synthetic',
    real: [whole('lookup-similar-dev'), whole('lookup-similar-test')],
    halves: [[whole('lookup-similar-dev')], [whole('lookup-similar-test')]],
    higherIsBetter: similarSynthetic.measures['S@5'].higherIsBetter,
    depth: similarSynthetic.pool.depth,
  },
  {
    name: 'duplicates',
    baseline: 'similar',
    measure: 'MRR@10',
    margin: 0.05,
    comparison: 'confirm-8214-duplicate',
    fresh: 'confirm-8214-duplicate-fresh',
    synthetic: 'duplicate-synthetic',
    real: [duplicatePart((query) => validSet.has(query))],
    halves: [
      [duplicatePart((query) => firstHalf.has(query))],
      [duplicatePart((query) => validSet.has(query) && !firstHalf.has(query))],
    ],
    higherIsBetter: duplicateSynthetic.measures['MRR@10'].higherIsBetter,
    depth: duplicateSynthetic.pool.depth,
  },
];

console.log(`${search.name}: fresh real, no gate`);
const searchHolds = await notWorseOnFresh(search, search.comparison);
// B names the jobs that held and those not shown not worse (failed or not
// proven), since B holds whenever search holds and any other job does not.
const held = ['search lookups'];
const open: string[] = [];
for (const job of gated) {
  console.log(`${job.name}: synthetic gate`);
  const passes = await gate(job);
  console.log(
    `  gate ${passes ? 'passes: judged on synthetic' : 'fails: judged on fresh real'}`,
  );
  const judged = passes
    ? await notWorse(job, job.comparison)
    : await notWorseOnFresh(job, job.fresh);
  // A passed gate reports the fresh real verdict beside, deciding nothing; a
  // failed one discards the synthetic set, so its verdict is not shown.
  if (passes) {
    console.log('  beside:');
    await notWorse(job, job.fresh);
  }
  (judged ? held : open).push(job.name);
}

let outcome: string;
if (!searchHolds) {
  outcome = 'C: worse on search lookups; both flags stay as today';
} else if (open.length === 0) {
  outcome =
    'A: not worse on all three jobs; list --search runs any-word-windows, --similar and --limit go';
} else {
  outcome = `B: not worse on ${held.join(' and ')}; not shown on ${open.join(' and ')}; one command, default any-word-windows, a meaning setting for ${open.join(' and ')}`;
}
console.log(`outcome ${outcome}`);
