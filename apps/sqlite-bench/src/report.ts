import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { isErrno } from '@zukhruf/fs';
import { z } from 'zod';

import type { Summary } from './analysis.ts';
import { encode } from './codec.ts';
import type { Settings } from './space.ts';

/** The run that measured a line of the ledger. */
export interface RunInfo {
  readonly startedAt: string;
  readonly seed: number;
  readonly repeats: number;
  readonly capture: string;
}

/**
 * Writes the run into `out/results.jsonl`, one line per configuration keyed by
 * its id: a line of a configuration this run measured replaces the line of an
 * earlier run, and the lines of other configurations stay. `out/results.md` is
 * this run's table, by median.
 */
export async function writeResults(
  out: string,
  summaries: readonly Summary[],
  baseline: Settings,
  run: RunInfo,
): Promise<string> {
  const ledger = join(out, 'results.jsonl');
  const lines = new Map<string, string>();
  try {
    for (const line of (await readFile(ledger, 'utf8')).split('\n')) {
      if (line === '') continue;
      const { id } = z.object({ id: z.string() }).parse(JSON.parse(line));
      lines.set(id, line);
    }
  } catch (error) {
    if (!isErrno(error, 'ENOENT')) throw error;
  }
  for (const summary of summaries) {
    lines.set(summary.candidate.id, encode(lineOf(summary, run)));
  }
  await writeFile(
    ledger,
    [...lines.values()].map((line) => `${line}\n`).join(''),
  );
  const table = tableOf(summaries, baseline, run);
  await writeFile(join(out, 'results.md'), table);
  return table;
}

function lineOf(summary: Summary, run: RunInfo) {
  const { id, settings } = summary.candidate;
  if (summary.status === 'rejected') {
    return { id, values: settings, run, rejected: summary.mismatch };
  }
  return {
    id,
    values: settings,
    run,
    responses: summary.responses,
    loadAverages: summary.loadAverages,
    commandMedians: Object.fromEntries(summary.commandMedians),
    median: summary.median,
    ci: summary.interval,
    ...(summary.baseline === undefined ? {} : { vsBaseline: summary.baseline }),
  };
}

function tableOf(
  summaries: readonly Summary[],
  baseline: Settings,
  run: RunInfo,
): string {
  const ms = (value: number) => value.toFixed(3);
  const measured = summaries
    .flatMap((summary) => (summary.status === 'measured' ? [summary] : []))
    .toSorted((a, b) => a.median - b.median);
  const rejected = summaries.flatMap((summary) =>
    summary.status === 'rejected' ? [summary] : [],
  );
  const loads = measured.flatMap(({ loadAverages }) => loadAverages);
  const rows = [
    '| configuration | settings | median ms | 95% CI | ratio to baseline (95% CI) | p | p (Holm) |',
    '| --- | --- | ---: | --- | --- | ---: | ---: |',
    ...measured.map((summary) => {
      const comparison = summary.baseline;
      return `| ${summary.candidate.id.slice(0, 12)} | ${changes(summary.candidate.settings, baseline)} | ${ms(summary.median)} | ${ms(summary.interval.low)}–${ms(summary.interval.high)} | ${
        comparison === undefined
          ? '—'
          : `${comparison.ratio.toFixed(3)} (${comparison.interval.low.toFixed(3)}–${comparison.interval.high.toFixed(3)})`
      } | ${comparison === undefined ? '—' : comparison.p.toFixed(4)} | ${comparison === undefined ? '—' : comparison.holm.toFixed(4)} |`;
    }),
    ...rejected.map(
      (summary) =>
        `| ${summary.candidate.id.slice(0, 12)} | ${changes(summary.candidate.settings, baseline)} | rejected at op ${summary.mismatch.op} (${summary.mismatch.command}) | | | | |`,
    ),
  ];
  return [
    `Seed ${run.seed}, ${run.repeats} repeats, started ${run.startedAt}, capture ${run.capture}. Response: weighted mean ms of an op. Load average ${Math.min(...loads).toFixed(2)}–${Math.max(...loads).toFixed(2)}.`,
    '',
    ...rows,
    '',
  ].join('\n');
}

/** The settings that differ from the baseline's, or "baseline". */
function changes(settings: Settings, baseline: Settings): string {
  const differ = Object.entries(settings).flatMap(([factor, value]) =>
    Object.entries(baseline).some(
      ([name, other]) => name === factor && other === value,
    )
      ? []
      : [`${factor}=${cell(value)}`],
  );
  return differ.length === 0 ? 'baseline' : differ.join(', ');
}

function cell(value: unknown): string {
  return JSON.stringify(value).replaceAll('|', '\\|').replaceAll('\n', ' ');
}
