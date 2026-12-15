import type { Generator } from '@zukhruf/random';
import {
  Holm,
  IidBootstrap,
  Linear,
  PairedPermutation,
  PercentileInterval,
} from '@zukhruf/statistics';

import { COMMANDS, type Command } from './commands.ts';
import type { Mismatch, Trial } from './experiment.ts';
import type { Candidate } from './space.ts';

const RESAMPLES = 10_000;

export interface Interval {
  readonly low: number;
  readonly high: number;
}

/** A configuration against the baseline: the ratio of their medians, its interval and its p-value. */
export interface Comparison {
  /** Median response of the configuration over the baseline's: below 1 is faster. */
  readonly ratio: number;
  readonly interval: Interval;
  readonly p: number;
  /** p after Holm's correction over every configuration compared in the run. */
  readonly holm: number;
}

/** What one run says of one configuration. */
export type Summary =
  | {
      readonly status: 'measured';
      readonly candidate: Candidate;
      readonly responses: readonly number[];
      readonly loadAverages: readonly number[];
      readonly commandMedians: ReadonlyMap<Command, number>;
      readonly median: number;
      /** The 95% percentile bootstrap interval of the median. */
      readonly interval: Interval;
      /** Absent for the baseline itself. */
      readonly baseline?: Comparison;
    }
  | {
      readonly status: 'rejected';
      readonly candidate: Candidate;
      readonly mismatch: Mismatch;
    };

// numpy's median: the mean of the two middle values when the count is even.
const median = (values: readonly number[]) =>
  new Linear().of(
    values.toSorted((a, b) => a - b),
    0.5,
  );

/**
 * The median response of each configuration with its 95% bootstrap interval,
 * and its comparison with the baseline.
 *
 * The interval of the ratio resamples the two configurations' passes apart,
 * with replacement (the two-sample percentile bootstrap of Efron & Tibshirani
 * 1993, ch. 8), since a pass of one is not paired with a pass of the other.
 *
 * The p-value: @zukhruf/statistics offers PairedPermutation and no
 * independent-samples permutation, so the test pairs the passes by repeat
 * index. The run order is shuffled over (configuration × repeat), so when
 * the configuration has no effect every pass of the two is exchangeable, and
 * swapping the two passes of any fixed pairing keeps the null distribution:
 * the test is valid, and loses only the swaps across pairs. The statistic is
 * the log of the ratio of medians, which a swap only negates. With R repeats
 * it takes all 2^R swap patterns, so its smallest p is 2 / 2^R.
 */
export function summarize(
  trials: readonly Trial[],
  baselineId: string,
  random: Generator,
): Summary[] {
  const randomIndex = (n: number) => {
    const [index] = random.integers(0, n, 1);
    if (index === undefined) throw new RangeError(`No index drawn below ${n}`);
    return index;
  };
  const bootstrap = new IidBootstrap({ nResamples: RESAMPLES, randomIndex });
  const percentile = new PercentileInterval({
    low: 0.025,
    high: 0.975,
    method: new Linear(),
  });
  const permutation = new PairedPermutation({
    nResamples: RESAMPLES,
    randomIndex,
  });

  const measured = trials.flatMap((trial) =>
    trial.status === 'measured'
      ? [
          {
            trial,
            responses: trial.passes.map(({ response }) => response),
          },
        ]
      : [],
  );
  const base = measured.find(({ trial }) => trial.candidate.id === baselineId);
  if (base === undefined) {
    throw new Error(`The run has no measured baseline ${baselineId}.`);
  }
  const medians = new Map(
    measured.map(({ trial, responses }) => [
      trial.candidate.id,
      bootstrap.distribution(responses, median),
    ]),
  );
  const baseMedians = medians.get(baselineId) ?? [];

  const compared = measured
    .filter(({ trial }) => trial.candidate.id !== baselineId)
    .map(({ trial, responses }) => {
      const own = medians.get(trial.candidate.id) ?? [];
      const ratios = own.map(
        (value, index) => value / (baseMedians[index] ?? Number.NaN),
      );
      const test = permutation.test(base.responses, responses, (x, y) =>
        Math.log(median(y) / median(x)),
      );
      return {
        id: trial.candidate.id,
        ratio: median(responses) / median(base.responses),
        interval: percentile.of(ratios),
        p: test.p,
      };
    });
  const holm = new Holm().adjust(compared.map(({ p }) => p));
  const comparisons = new Map(
    compared.map(({ id, ratio, interval, p }, index) => [
      id,
      {
        ratio,
        interval: { low: interval.low, high: interval.high },
        p,
        holm: holm[index] ?? Number.NaN,
      },
    ]),
  );

  return trials.map((trial) => {
    if (trial.status === 'rejected') return trial;
    const responses = trial.passes.map(({ response }) => response);
    const interval = percentile.of(medians.get(trial.candidate.id) ?? []);
    const comparison = comparisons.get(trial.candidate.id);
    return {
      status: 'measured',
      candidate: trial.candidate,
      responses,
      loadAverages: trial.passes.map(({ loadAverage }) => loadAverage),
      commandMedians: new Map(
        COMMANDS.map((command) => [
          command,
          median(
            trial.passes.map(({ commandMs }) => commandMs.get(command) ?? 0),
          ),
        ]),
      ),
      median: median(responses),
      interval: { low: interval.low, high: interval.high },
      ...(comparison === undefined ? {} : { baseline: comparison }),
    };
  });
}
