import { hash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

import {
  ClaudeCodeStore,
  SessionReadError,
  type Trajectory,
} from '@deepagents/trajectory';
import { open } from '@zukhruf/sqlite-open';
import { subDays } from 'date-fns';

import {
  embeddingModel,
  searchIndex,
  searchRetrievers,
} from '@agent-backlog/search';

import { type Lookup, type Origin, lookups, searches } from './lookups.ts';

const DAYS = 14;
const BACKLOG = join(homedir(), '.agent-backlog');
const OUT = new URL('../data/tests.json', import.meta.url);

/**
 * The note in an item's description that names the item it duplicates, as
 * the research notes' pairs.ts finds them.
 */
const DUPLICATE_NOTE =
  /duplicates? (?:of )?#(\d+)|dup(?:licate)? of #(\d+)|same as #(\d+)|supersed(?:es|ed by) #(\d+)/i;

type Expected = Readonly<Record<string, 1>>;
type Vars = {
  readonly query: string;
  readonly queryId: string;
  readonly expected: Expected;
};

/** A promptfoo test, in the vars @zukhruf/mteb/promptfoo scorers read. */
type EvalTest =
  | {
      readonly vars: Vars & { readonly exclude: readonly number[] };
      readonly metadata: { readonly job: 'duplicate' };
    }
  | {
      readonly vars: Vars;
      readonly metadata: { readonly job: 'lookup'; readonly origin: Origin };
    }
  | { readonly vars: Vars; readonly metadata: { readonly job: 'listing' } };

/** A stable id: the job and a short hash of the query and its label. */
function queryId(job: EvalTest['metadata']['job'], ...key: unknown[]) {
  return `${job}-${hash('sha256', JSON.stringify(key)).slice(0, 12)}`;
}

function expectedOf(ids: Iterable<number>): Expected {
  return Object.fromEntries([...ids].map((id) => [String(id), 1 as const]));
}

/** Each item whose description names the item it duplicates. */
function duplicateTests(): EvalTest[] {
  using database = open(join(BACKLOG, 'backlog.sqlite'), { readOnly: true });
  const rows = database
    .prepare('SELECT id, title, description FROM backlog_items')
    .all()
    .map((row) => ({
      id: Number(row.id),
      title: String(row.title),
      description: String(row.description),
    }));
  const ids = new Set(rows.map(({ id }) => id));
  return rows.flatMap(({ id, title, description }): EvalTest[] => {
    const match = DUPLICATE_NOTE.exec(description);
    const target = Number(match?.slice(1).find(Boolean));
    if (!ids.has(target) || target === id) return [];
    const query = `${title}\n${description}`;
    return [
      {
        vars: {
          query,
          queryId: queryId('duplicate', query, id),
          expected: expectedOf([target]),
          exclude: [id],
        },
        metadata: { job: 'duplicate' },
      },
    ];
  });
}

/** The Bash commands of an agent step whose call has its result. */
function answeredBashCommands(step: Trajectory['steps'][number]): string[] {
  if (step.source !== 'agent') return [];
  return (step.tool_calls ?? []).flatMap((call) => {
    const { command } = call.arguments;
    const answered = step.observation?.results.some(
      (result) => result.source_call_id === call.tool_call_id,
    );
    if (call.function_name !== 'Bash' || typeof command !== 'string') return [];
    return answered ? [command] : [];
  });
}

/**
 * The Bash command lines of each transcript, main and subagent, in order:
 * every call that has its result, as the housekeeping skill's
 * lib/session.mjs toolCalls walks them.
 */
function bashTranscripts(trajectory: Trajectory): string[][] {
  return [trajectory, ...(trajectory.subagent_trajectories ?? [])].map(
    ({ steps }) => steps.flatMap(answeredBashCommands),
  );
}

/** The lookups and searches of the Claude Code transcripts of the last days. */
async function minedTranscripts() {
  const store = new ClaudeCodeStore({ root: join(homedir(), '.claude') });
  const since = subDays(new Date(), DAYS);
  const foundLookups: Lookup[] = [];
  const foundSearches = new Set<string>();
  let unreadable = 0;
  for await (const { session } of store.sessions({ since })) {
    try {
      const { trajectory } = await store.adapter.read(session, {
        subagents: true,
      });
      for (const commands of bashTranscripts(trajectory)) {
        foundLookups.push(...lookups(commands));
        for (const search of searches(commands))
          if (search.origin === 'search') foundSearches.add(search.query);
      }
    } catch (error) {
      if (!(error instanceof SessionReadError)) throw error;
      unreadable += 1;
    }
  }
  if (unreadable > 0)
    console.warn(`${unreadable} transcripts could not be read`);
  return { lookups: foundLookups, searches: foundSearches };
}

function lookupTests(found: readonly Lookup[]): EvalTest[] {
  const seen = new Set<string>();
  return found.flatMap(({ query, origin, id }): EvalTest[] => {
    const key = JSON.stringify([query, id]);
    if (seen.has(key)) return [];
    seen.add(key);
    return [
      {
        vars: {
          query,
          queryId: queryId('lookup', query, id),
          expected: expectedOf([id]),
        },
        metadata: { job: 'lookup', origin },
      },
    ];
  });
}

/** Each search with every item today's `list --search` finds for it. */
async function listingTests(queries: Iterable<string>): Promise<EvalTest[]> {
  // everyWord ranks by keywords alone and never calls the model.
  const model = embeddingModel(undefined);
  const { vectorizer } = searchIndex({ directory: BACKLOG, model });
  using database = open(vectorizer.into.path, { readOnly: true });
  const { everyWord } = searchRetrievers({
    database,
    contract: vectorizer.contract,
    model,
  });
  const counted = database
    .prepare(`SELECT count(*) AS count FROM "${vectorizer.contract.passages}"`)
    .get();
  const topK = Number(counted?.count);
  const tests: EvalTest[] = [];
  for (const query of queries) {
    const found = await everyWord.retrieve(query, { topK });
    tests.push({
      vars: {
        query,
        queryId: queryId('listing', query),
        expected: expectedOf(
          found.passages.map(({ passage }) => Number(passage.source)),
        ),
      },
      metadata: { job: 'listing' },
    });
  }
  return tests;
}

const mined = await minedTranscripts();
const tests = [
  ...duplicateTests(),
  ...lookupTests(mined.lookups),
  ...(await listingTests(mined.searches)),
];
await mkdir(new URL('.', OUT), { recursive: true });
await writeFile(OUT, `${JSON.stringify(tests, null, 2)}\n`);

const counts = Map.groupBy(tests, ({ metadata }) =>
  metadata.job === 'lookup'
    ? `${metadata.job} (${metadata.origin})`
    : metadata.job,
);
for (const [group, members] of counts)
  console.log(`${group}: ${members.length}`);
console.log(`total: ${tests.length} → ${OUT.pathname}`);
