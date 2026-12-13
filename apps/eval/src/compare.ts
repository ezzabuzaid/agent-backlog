// Is the change better than the baseline beyond chance? Reads the promptfoo
// output file of the eval, and compares two of its providers, test by test,
// with the paired bootstrap of @zukhruf/evals:
//
//   node compare.ts <out.json | -> <baseline label> <change label>
//     [--job <duplicate|lookup>] [--origin <search|similar>] [page.html]
//
// A file of - reads the output on stdin. --job and --origin keep the tests
// whose metadata names that job or origin.
// It prints the page as Markdown, and writes it as HTML when a path is given.
// A copy of mteb's recipes/compare-runs/compare.ts (docs/copied-code.md M9).
import { readFile, writeFile } from 'node:fs/promises';
import { text } from 'node:stream/consumers';
import { parseArgs } from 'node:util';

import {
  Bootstrap,
  type Call,
  ManyToOneVerdicts,
  PairedComparison,
  RunLog,
  RunPair,
} from '@zukhruf/evals';
import {
  PromptfooCall,
  type PromptfooResult,
  PromptfooSamples,
} from '@zukhruf/evals/promptfoo';
import { type QrelsCase, QrelsVarsCase } from '@zukhruf/evals/ranking';
import {
  Cutoffs,
  HtmlRenderer,
  MarkdownRenderer,
  Page,
  TestScores,
  Verdicts,
} from '@zukhruf/evals/report';
import { defaultRng } from '@zukhruf/random';
import { Linear, PercentileInterval } from '@zukhruf/statistics';

const usage =
  'node compare.ts <out.json | -> <baseline label> <change label> [--job <duplicate|lookup>] [--origin <search|similar>] [page.html]';
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { job: { type: 'string' }, origin: { type: 'string' } },
});
const [file, baselineLabel, changeLabel, html, ...extra] = positionals;
if (
  file === undefined ||
  baselineLabel === undefined ||
  changeLabel === undefined ||
  extra.length > 0
)
  throw new Error(usage);
const jobs = ['duplicate', 'lookup'];
const origins = ['search', 'similar'];
if (values.job !== undefined && !jobs.includes(values.job))
  throw new RangeError(`--job is one of ${jobs.join(', ')}, not ${values.job}`);
if (values.origin !== undefined && !origins.includes(values.origin))
  throw new RangeError(
    `--origin is one of ${origins.join(', ')}, not ${values.origin}`,
  );
const filters = Object.entries({ job: values.job, origin: values.origin });

type Row = PromptfooResult & { readonly provider: { readonly label: string } };
const output: {
  readonly evalId: string;
  readonly results: { readonly timestamp: string; readonly results: Row[] };
} = JSON.parse(
  await (file === '-' ? text(process.stdin) : readFile(file, 'utf8')),
);

// The run of one provider on the kept tests: one sample for each test, the
// query of vars.queryId, scored by the assertions of the eval under MTEB's
// names.
function runOf(
  label: string,
): RunLog<unknown, QrelsCase, { readonly call: Call }> {
  const rows = output.results.results.filter(
    ({ provider, testCase }) =>
      provider.label === label &&
      filters.every(
        ([key, value]) =>
          value === undefined || testCase.metadata?.[key] === value,
      ),
  );
  if (rows.length === 0)
    throw new RangeError(
      `The eval has no test of the provider labelled ${label}${filters
        .filter(([, value]) => value !== undefined)
        .map(([key, value]) => ` with ${key} ${value}`)
        .join('')}`,
    );
  // Each provider of the eval is its own run, so its id names both.
  return new RunLog(
    {
      id: `${output.evalId}/${label}`,
      label,
      createdAt: new Date(output.results.timestamp),
    },
    new PromptfooSamples(rows, {
      test: (result) => String(result.vars['queryId']),
      cases: new QrelsVarsCase(),
      answer: (answer) => answer,
      call: new PromptfooCall(),
    }),
  );
}

// A seeded generator, so a second run draws the same resamples.
const generator = defaultRng(2026);
const resampling = {
  nResamples: 10_000,
  randomIndex: (n: number) => {
    const [index] = generator.integers(0, n, 1);
    if (index === undefined) throw new RangeError(`No index drawn below ${n}`);
    return index;
  },
  interval: new PercentileInterval({
    low: 0.025,
    high: 0.975,
    method: new Linear(),
  }),
};

const pair = new RunPair(runOf(baselineLabel), runOf(changeLabel));
const [verdicts] = new ManyToOneVerdicts({
  primary: { name: 'ndcg_at_10', higherIsBetter: true },
  secondaries: [
    { name: 'recall_at_10', higherIsBetter: true },
    { name: 'mrr_at_10', higherIsBetter: true },
  ],
  comparison: new PairedComparison(resampling),
}).verdicts({
  baseline: {
    id: pair.baseline.info.id,
    experiment: pair.baseline.experiment(),
  },
  changes: [{ id: pair.change.info.id, experiment: pair.change.experiment() }],
});
const page = new Page(`${changeLabel} against ${baselineLabel}`, [
  new Verdicts(pair, { verdicts }),
  new Cutoffs(pair, {
    score: 'recall',
    cutoffs: [1, 5, 10],
    bootstrap: new Bootstrap(resampling),
  }),
  new TestScores(pair, { score: 'ndcg_at_10' }),
]);

console.log(new MarkdownRenderer().render(page));
if (html !== undefined) await writeFile(html, new HtmlRenderer().render(page));
