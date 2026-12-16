import { settings } from './startup.ts';

import { readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { getHFHubCachePath, uploadFiles } from '@huggingface/hub';
import { SemaphoreSlim } from '@zukhruf/async';
import { HfDatasetLayout, Qrels, TestCollection } from '@zukhruf/evals/ranking';
import { TemporaryFiles } from '@zukhruf/fs';
import { HfFileSystem } from '@zukhruf/fs/hugging-face';
import { open } from '@zukhruf/sqlite-open';
import { z } from 'zod';

import {
  type Example,
  type Item,
  type Job,
  modelCache,
  overlap,
  prompt,
  quantile,
  sampleTargets,
  seeded,
  synthesize,
  tokens,
  zdrModel,
} from './synthetic-queries.ts';

// node --env-file=.env apps/eval/dataset/src/synthetic-collections.ts
//   [estimate | write | upload]
// estimate prints the bound of the cost and sends nothing; write also
// generates the queries and writes the subsets to a fresh folder in the
// system's temporary folder; upload also uploads that folder's new files.

const { positionals } = parseArgs({ allowPositionals: true });
const step = positionals[0] ?? 'estimate';
if (step !== 'estimate' && step !== 'write' && step !== 'upload')
  throw new Error(`The step is estimate, write or upload, not "${step}".`);

const DATASET = {
  type: 'dataset',
  name: 'ezzabuzaid/agent-backlog-search',
} as const;
const SNAPSHOT = new HfFileSystem({
  repo: DATASET,
  revision: '930a600d180c24734a2ece009fa99c8098b43910',
  cacheDir: getHFHubCachePath(),
  accessToken: settings.HF_TOKEN,
});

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
const items = [...corpus].map(([id, { title, text }]): Item => ({
  id,
  title: title ?? '',
  text,
}));
const item = (id: string): Item => {
  const document = corpus.get(id);
  if (document === undefined)
    throw new Error(`corpus.jsonl lacks the item ${id}.`);
  return { id, title: document.title ?? '', text: document.text };
};

/** A real query, its id and the item that answers it. */
type Real = {
  readonly id: string;
  readonly query: string;
  readonly answer: string;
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

const done = doneItems();

const jobs = JOBS.map((job) => {
  const examples = seeded(
    examplePool[job],
    ({ id }) => id,
    `${SEED}:examples:${job}`,
  )
    .slice(0, EXAMPLES)
    .map(({ id, query, answer }) => ({ id, query, item: item(answer) }));
  const answers = reals[job].map(({ answer }) => answer);
  const doneShare =
    answers.filter((id) => done.has(id)).length / answers.length;
  const exampleIds = new Set(examples.flatMap(({ id, item }) => [id, item.id]));
  const sample = (count: number, share: number, exclude: ReadonlySet<string>) =>
    sampleTargets({
      items,
      done,
      doneShare: share,
      exclude,
      count,
      seed: `${SEED}:targets:${job}`,
    });
  const pilot = sample(PILOT_TARGETS, doneShare, exampleIds);
  const exclude = new Set([...exampleIds, ...pilot.map(({ id }) => id)]);
  // Each status in the seeded order, to walk down until its share is kept.
  const doneKept = Math.round(KEPT * doneShare);
  const strata = [
    { order: sample(items.length, 1, exclude), quota: doneKept },
    { order: sample(items.length, 0, exclude), quota: KEPT - doneKept },
  ];
  return {
    job,
    examples: examples.map(({ query, item }): Example => ({ query, item })),
    strata,
    limit: quantile(
      reals[job].map(({ query, answer }) => overlap(query, item(answer))),
      0.9,
    ),
  };
});

// The costliest ZDR endpoint of the model, so the estimate is a bound
// whichever of them OpenRouter routes to.
const ZdrEndpoints = z.object({
  data: z.array(
    z.object({
      model_id: z.string(),
      provider_name: z.string(),
      pricing: z.object({ prompt: z.string(), completion: z.string() }),
    }),
  ),
});
const endpoints = ZdrEndpoints.parse(
  await (await fetch('https://openrouter.ai/api/v1/endpoints/zdr')).json(),
).data.filter(({ model_id }) => model_id === MODEL);
if (endpoints.length === 0)
  throw new Error(`${MODEL} has no endpoint on OpenRouter's ZDR list.`);
const zdrEndpoints = new Set(
  endpoints.map(({ provider_name }) => provider_name),
);
const price = {
  prompt: Math.max(...endpoints.map(({ pricing }) => Number(pricing.prompt))),
  completion: Math.max(
    ...endpoints.map(({ pricing }) => Number(pricing.completion)),
  ),
};
// 3 characters a token is below a tokenizer's average for English and code,
// and the pilot measured up to 1.25 times that, so the count is high.
const promptTokens = (job: Job, examples: readonly Example[], target: Item) => {
  const { system, prompt: text } = prompt(job, examples, target);
  return Math.ceil(((system.length + text.length) / 3) * 1.25);
};
const estimate = jobs.reduce((total, { job, examples, strata, limit }) => {
  const targets = strata.flatMap(({ order, quota }) =>
    order.slice(0, Math.ceil((MAX_CALLS * quota) / KEPT)),
  );
  const input = targets.reduce(
    (sum, target) => sum + promptTokens(job, examples, target),
    0,
  );
  const cost =
    input * price.prompt +
    targets.length * MAX_OUTPUT_TOKENS * price.completion;
  console.log(
    `${job}: at most ${targets.length} calls, ${Math.round(input / targets.length)} prompt tokens a call, $${cost.toFixed(4)}; overlap limit ${limit.toFixed(3)}`,
  );
  return total + cost;
}, 0);
console.log(
  `${MODEL} on ${endpoints.length} ZDR endpoints, at most $${(price.prompt * 1e6).toFixed(3)} in and $${(price.completion * 1e6).toFixed(3)} out per million tokens: at most $${estimate.toFixed(4)} of the $${BUDGET} budget.`,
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
  join(repo, 'README.md'),
  withQueries(
    await readBytes('README.md').then((bytes) => bytes.toString('utf8')),
    JOBS.map((job) => `${job}-synthetic`),
  ),
);

const spent = await writeSubsets();
console.log(
  `Spent $${spent.toFixed(4)}; ${hits.size} answers came from the cache. Served by ${[...served].map(([endpoint, count]) => `${endpoint} ${count}`).join(', ')}, all on the ZDR list.`,
);

// Each job's synthetic subset, written to the folder; it returns what the
// calls that the cache did not answer cost.
async function writeSubsets(): Promise<number> {
  let spent = 0;
  for (const { job, examples, strata, limit } of jobs) {
    const queries = new Map<string, string>();
    let calls = 0;
    for (const { order, quota } of strata) {
      let kept = 0;
      let next = 0;
      // Each wave asks for what is still missing, so no target past the one
      // that fills the quota is sent.
      while (kept < quota) {
        const wave = order.slice(next, next + quota - kept);
        if (wave.length === 0)
          throw new Error(
            `${job}: the seeded order ran out before ${quota} were kept.`,
          );
        if (calls + wave.length > MAX_CALLS)
          throw new Error(
            `${job}: ${MAX_CALLS} calls kept fewer than ${KEPT} queries.`,
          );
        if (spent > BUDGET) throw new Error(`$${spent} spent; the run stops.`);
        next += wave.length;
        calls += wave.length;
        const results = await Promise.all(
          wave.map(async (target) => {
            using _ = await semaphore.acquire({ signal: undefined });
            return {
              target,
              ...(await synthesize(model, job, examples, target, {
                maxOutputTokens: MAX_OUTPUT_TOKENS,
              })),
            };
          }),
        );
        for (const { target, query, endpoint, cost, responseId } of results) {
          if (endpoint === undefined || !zdrEndpoints.has(endpoint))
            throw new Error(
              `${endpoint} served ${MODEL}, and it is not on the ZDR list.`,
            );
          served.set(endpoint, (served.get(endpoint) ?? 0) + 1);
          if (responseId === undefined || !hits.has(responseId))
            spent += cost ?? 0;
          if (tokens(query).length === 0 || overlap(query, target) > limit)
            continue;
          queries.set(`synthetic-${job}-${target.id}`, query);
          kept++;
        }
      }
    }
    console.log(`${job}: ${calls} calls, ${queries.size} queries kept.`);
    // A synthetic query is no document of the corpus, and its id is no item's,
    // so the scorer keeps every ranked item, its answer too.
    await new HfDatasetLayout({
      subset: `${job}-synthetic`,
      split: 'test',
    }).write(
      new TestCollection({
        ignoreIdenticalIds: false,
        corpus,
        queries,
        qrels: new Qrels(
          new Map(
            [...queries.keys()].map((id) => [
              id,
              new Map([[id.slice(`synthetic-${job}-`.length), 1]]),
            ]),
          ),
        ),
      }),
      repo,
    );
  }
  return spent;
}

if (!(await readFile(join(repo, 'corpus.jsonl'))).equals(corpusBytes))
  throw new Error(`${repo}/corpus.jsonl is not the snapshot's corpus.jsonl.`);
if (step === 'write') {
  console.log(`Wrote ${repo}.`);
  process.exit(0);
}

const upload = await uploadFiles({
  repo: DATASET,
  accessToken: settings.HF_TOKEN,
  files: [
    'README.md',
    ...JOBS.flatMap((job) => [
      `${job}-synthetic/queries.jsonl`,
      `qrels/${job}-synthetic/test.jsonl`,
    ]),
  ].map((path) => ({ path, content: pathToFileURL(join(repo, path)) })),
  commitTitle: `The synthetic subsets: ${KEPT} queries of ${MODEL} for each of similar and duplicate`,
});
if (upload === undefined) throw new Error(`Nothing was uploaded from ${repo}.`);
console.log(`Uploaded ${repo} to ${DATASET.name} at ${upload.commit.oid}.`);

// The items that are done in agent-backlog's database today.
function doneItems(): ReadonlySet<string> {
  using database = open(join(homedir(), '.agent-backlog', 'backlog.sqlite'), {
    readOnly: true,
  });
  return new Set(
    database
      .prepare(`SELECT id FROM backlog_items WHERE status = 'done'`)
      .all()
      .map((row) => String(row.id)),
  );
}

// The card with a queries config for each subset, before its closing `---`:
// HfDatasetLayout writes a subset's queries to the file its config names.
function withQueries(text: string, subsets: readonly string[]): string {
  const end = text.indexOf('\n---\n', 3);
  if (!text.startsWith('---\n') || end === -1)
    throw new Error('README.md has no front matter.');
  const configs = subsets.map(
    (subset) =>
      `- config_name: ${subset}-queries\n  data_files:\n  - split: queries\n    path: ${subset}/queries.jsonl\n`,
  );
  return `${text.slice(0, end + 1)}${configs.join('')}${text.slice(end + 1)}`;
}

async function readBytes(name: string): Promise<Buffer> {
  await using file = await SNAPSHOT.open(name);
  return await file.readFile();
}
