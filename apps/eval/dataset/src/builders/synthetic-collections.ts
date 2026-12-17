import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

import { SemaphoreSlim } from '@zukhruf/async';
import { DatasetCard } from '@zukhruf/evals/hugging-face';
import { HfDatasetLayout } from '@zukhruf/evals/ranking';
import { TemporaryFiles } from '@zukhruf/fs';

import { CARD, withSyntheticQueries } from '../dataset/cards.ts';
import { pairsCollection } from '../dataset/collections.ts';
import { datasetAt } from '../dataset/dataset.ts';
import { publishCommand } from '../dataset/publish.ts';
import { Backlog } from '../sources/backlog.ts';
import { generate } from '../synthetic/generate.ts';
import { modelCache, zdrModel } from '../synthetic/model.ts';
import { type Real, plan } from '../synthetic/plan.ts';
import { type Document, type Job } from '../synthetic/prompt.ts';
import {
  estimate as jobEstimate,
  zdrEndpoints,
} from '../synthetic/zdr-endpoints.ts';

// node --env-file=.env apps/eval/dataset/src/builders/synthetic-collections.ts
//   [estimate | write]
// estimate prints the bound of the cost and sends nothing; write also
// generates the queries and writes the subsets to a fresh folder in the
// system's temporary folder, whose files the publish-update target publishes.

const { positionals } = parseArgs({ allowPositionals: true });
const step = positionals[0] ?? 'estimate';
if (step !== 'estimate' && step !== 'write')
  throw new Error(`The step is estimate or write, not "${step}".`);

const SNAPSHOT = datasetAt('930a600d180c24734a2ece009fa99c8098b43910');

// The model that the pilot of #8214 picked for both jobs, at the settings it
// was measured with.
const MODEL = 'qwen/qwen4-35b-a3b';
const MAX_OUTPUT_TOKENS = 256;
const KEPT = 300;
// The pilot kept half of its similar queries; a job that needs more calls
// than this stops before it spends past the estimate.
const MAX_CALLS = 4 * KEPT;
// Ezz's approval of #8214's full run, in dollars.
const BUDGET = 10;
// The pilot's seeds: the same examples, and its targets' order, of which
// this run takes the targets after the pilot's.
const SEED = '8214-step2a';
const EXAMPLES = 8;
const PILOT_TARGETS = 40;
const JOBS = ['similar', 'duplicate'] as const satisfies readonly Job[];

const corpus = (
  await new HfDatasetLayout({ subset: 'similar', split: 'test' }).read(SNAPSHOT)
).corpus;
const items = [...corpus].map(([id, { title, text }]): Document => ({
  id,
  title: title ?? '',
  text,
}));
const item = (id: string): Document => {
  const document = corpus.get(id);
  if (document === undefined)
    throw new Error(`corpus.jsonl lacks the item ${id}.`);
  return { id, title: document.title ?? '', text: document.text };
};

const real = async (subset: string, split: string): Promise<Real[]> => {
  const { queries, qrels } = await new HfDatasetLayout({ subset, split }).read(
    SNAPSHOT,
  );
  return [...queries].map(([id, query]) => {
    const [answer] = qrels.case(id).expected.keys();
    if (answer === undefined) throw new Error(`The query ${id} has no answer.`);
    return { id, query, answer };
  });
};
const similarDev = await real('similar', 'dev');
// A duplicate pair counts when the item it names was filed before the query
// item, so the agent could have found it (#8233).
const duplicates = (await real('duplicate', 'test')).filter(
  ({ id, answer }) => Number(answer) < Number(id),
);
const reals: Record<Job, readonly Real[]> = {
  similar: [...similarDev, ...(await real('similar', 'test'))],
  duplicate: duplicates,
};
// Few-shot examples come from real dev queries only.
const examplePool: Record<Job, readonly Real[]> = {
  similar: similarDev,
  duplicate: duplicates,
};

const done = Backlog.local().doneIds();

const jobs = JOBS.map((job) =>
  plan({
    job,
    items,
    item,
    reals: reals[job],
    examplePool: examplePool[job],
    done,
    seed: SEED,
    exampleCount: EXAMPLES,
    pilotTargets: PILOT_TARGETS,
    kept: KEPT,
  }),
);

const endpoints = await zdrEndpoints(MODEL);
const estimate = jobs.reduce((total, jobPlan) => {
  const { calls, promptTokens, cost } = jobEstimate(jobPlan, endpoints.price, {
    maxCalls: MAX_CALLS,
    kept: KEPT,
    maxOutputTokens: MAX_OUTPUT_TOKENS,
  });
  console.log(
    `${jobPlan.job}: at most ${calls} calls, ${Math.round(promptTokens / calls)} prompt tokens a call, $${cost.toFixed(4)}; overlap limit ${jobPlan.limit.toFixed(3)}`,
  );
  return total + cost;
}, 0);
console.log(
  `${MODEL} on ${endpoints.count} ZDR endpoints, at most $${(endpoints.price.prompt * 1e6).toFixed(3)} in and $${(endpoints.price.completion * 1e6).toFixed(3)} out per million tokens: at most $${estimate.toFixed(4)} of the $${BUDGET} budget.`,
);
// A call to the model is paid, so the bound decides before any call.
if (estimate > BUDGET)
  throw new Error(`The estimate is above the budget; nothing is sent.`);
if (step === 'estimate') process.exit(0);

await using scope = new AsyncDisposableStack();
const store = modelCache(scope.use(new DisposableStack()));
const hits = new Set<string>();
const model = zdrModel(MODEL, store, {
  reasoning: 'none',
  onHit: (hit) => {
    if (hit.type === 'generate' && hit.result.response?.id !== undefined)
      hits.add(hit.result.response.id);
  },
});
const semaphore = new SemaphoreSlim(8);
const served = new Map<string, number>();

// Not disposed: the folder outlives the script, so its files can be read at the
// path that the script prints last.
const { path: repo } = await new TemporaryFiles().directory(
  'agent-backlog-search-synthetic-',
);
// The snapshot's corpus, so every write keeps its bytes, and a card whose
// configs send each subset's queries to a file of its own, so queries.jsonl
// keeps its bytes too.
const corpusBytes = await readBytes('corpus.jsonl');
await writeFile(join(repo, 'corpus.jsonl'), corpusBytes);
await writeFile(
  join(repo, CARD),
  withSyntheticQueries(
    DatasetCard.parse(CARD, (await readBytes(CARD)).toString('utf8')),
    JOBS.map((job) => `${job}-synthetic`),
  ).toString(),
);

const spent = await writeSubsets();
console.log(
  `Spent $${spent.toFixed(4)}; ${hits.size} answers came from the cache. Served by ${[...served].map(([endpoint, count]) => `${endpoint} ${count}`).join(', ')}, all on the ZDR list.`,
);

// Each job's synthetic subset, written to the folder; it returns what the
// calls that the cache did not answer cost.
async function writeSubsets(): Promise<number> {
  let spent = 0;
  for (const jobPlan of jobs) {
    const generated = await generate({
      plan: jobPlan,
      model,
      modelId: MODEL,
      semaphore,
      zdr: endpoints.names,
      hits,
      spent,
      maxCalls: MAX_CALLS,
      kept: KEPT,
      budget: BUDGET,
      maxOutputTokens: MAX_OUTPUT_TOKENS,
    });
    spent = generated.spent;
    for (const [endpoint, count] of generated.served)
      served.set(endpoint, (served.get(endpoint) ?? 0) + count);
    console.log(
      `${jobPlan.job}: ${generated.calls} calls, ${generated.pairs.length} queries kept.`,
    );
    // A synthetic query is no document of the corpus, and its id is no item's,
    // so the scorer keeps every ranked item, its answer too.
    await new HfDatasetLayout({
      subset: `${jobPlan.job}-synthetic`,
      split: 'test',
    }).write(
      pairsCollection(corpus, generated.pairs, { ignoreIdenticalIds: false }),
      repo,
    );
  }
  return spent;
}

if (!(await readFile(join(repo, 'corpus.jsonl'))).equals(corpusBytes))
  throw new Error(`${repo}/corpus.jsonl is not the snapshot's corpus.jsonl.`);
console.log(`Wrote ${repo}. Publish it as an update of the files it holds:`);
console.log(
  publishCommand({
    kind: 'update',
    folder: repo,
    message: `The synthetic subsets: ${KEPT} queries of ${MODEL} for each of similar and duplicate`,
  }),
);

async function readBytes(name: string): Promise<Buffer> {
  await using file = await SNAPSHOT.open(name);
  return await file.readFile();
}
