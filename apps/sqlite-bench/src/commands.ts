import { dirname } from 'node:path';

import { open } from '@zukhruf/sqlite-open';

import type {
  BacklogFilters,
  BacklogKind,
  Condition,
  GitRepository,
  WorkType,
} from '@agent-backlog/backlog';
import { readinessOf } from '@agent-backlog/backlog';
import { BacklogRepository, readNumber } from '@agent-backlog/backlog-store';
import { ConditionEvaluator } from '@agent-backlog/readiness';
import {
  embeddingModel,
  searchIndex,
  searchRetrievers,
} from '@agent-backlog/search';

/** The agent-backlog commands whose SQLite work the capture records. */
export const COMMANDS = [
  'show',
  'list',
  'list --search',
  'ready',
  'decisions',
  'add',
  'update',
  'done',
] as const;

export type Command = (typeof COMMANDS)[number];

/** One command call with the operands and flags it ran with. */
export type CommandCall =
  | { readonly command: 'show'; readonly id: number }
  | { readonly command: 'list'; readonly repository: GitRepository }
  | {
      readonly command: 'list --search';
      readonly repository: GitRepository;
      readonly words: string;
    }
  | { readonly command: 'ready'; readonly repository: GitRepository }
  | { readonly command: 'decisions'; readonly repository: GitRepository }
  | {
      readonly command: 'add';
      readonly repository: GitRepository;
      readonly title: string;
      readonly kind: BacklogKind;
      readonly workType: WorkType;
      readonly description: string;
    }
  | {
      readonly command: 'update';
      readonly id: number;
      readonly description: string;
    }
  | { readonly command: 'done'; readonly id: number };

/** The files a call reads, and the Claude Code session that writes. */
export interface CallFiles {
  /** The folder of backlog.sqlite, as the CLI's getBacklogDirectory gives it. */
  readonly backlogDirectory: string;
  /** The search index, read-only. */
  readonly searchFile: string;
  /** The session of each write: CLAUDE_CODE_SESSION_ID in the CLI. */
  readonly session: string;
}

/**
 * Runs the repository and evaluator calls that the CLI's command makes
 * (apps/cli/src/cli/commands.ts), without printing. Each call opens the
 * backlog as one CLI process does (apps/cli/src/cli/command-layer.ts openBacklog) and
 * closes it after. A call stands in for the CLI's current Git checkout with
 * its `repository`, so it registers that repository as the CLI does.
 */
export async function runCall(
  call: CommandCall,
  files: CallFiles,
): Promise<void> {
  const repository = new BacklogRepository(files.backlogDirectory);
  try {
    switch (call.command) {
      case 'show':
        await show(repository, call.id);
        return;
      case 'list':
        await list(repository, call.repository);
        return;
      case 'list --search':
        await search(repository, files.searchFile, call);
        return;
      case 'ready':
        await ready(repository, call.repository);
        return;
      case 'decisions':
        repository.conditions.openDecisions(
          repository.registerRepository(call.repository).id,
        );
        return;
      case 'add': {
        // commands.ts addItem, with no condition flags.
        const item = repository.create(
          call.repository,
          {
            title: call.title,
            kind: call.kind,
            workType: call.workType,
            description: call.description,
            source: undefined,
          },
          [],
          { session: files.session, action: 'add' },
        );
        await show(repository, item.id);
        return;
      }
      case 'update':
        // commands.ts updateItem with --description only.
        repository.update(
          call.id,
          {
            repositoryId: undefined,
            title: undefined,
            description: call.description,
            kind: undefined,
            workType: undefined,
            source: undefined,
          },
          { session: files.session, action: 'update' },
        );
        return;
      case 'done':
        // commands.ts setItemStatus.
        repository.setStatus(call.id, 'done', {
          session: files.session,
          action: 'done',
        });
    }
  } finally {
    repository.close();
  }
}

/** The filter of a keyword search, as @zukhruf/retrieval takes it. */
type Filter = NonNullable<
  NonNullable<
    Parameters<ReturnType<typeof searchRetrievers>['everyWord']['retrieve']>[1]
  >['filter']
>;

/** commands.ts showItem. */
async function show(repository: BacklogRepository, id: number) {
  const item = repository.get(id);
  const conditions = (await evaluateConditions(repository, [id])).get(id) ?? [];
  return readinessOf(item, conditions);
}

/** commands.ts listItems with no flag: the items of the current repository. */
async function list(repository: BacklogRepository, current: GitRepository) {
  const items = repository.list(scopeOf(repository, current));
  await evaluateConditions(
    repository,
    items.filter((item) => item.status === 'open').map((item) => item.id),
  );
}

/**
 * commands.ts listItems with --search: BacklogSearch.keywords
 * (packages/search/src/backlog-search.ts) without its keyword pass, so it
 * reads the index as the snapshot left it; then the items of the ids.
 */
async function search(
  repository: BacklogRepository,
  searchFile: string,
  call: Extract<CommandCall, { command: 'list --search' }>,
) {
  const filters = scopeOf(repository, call.repository);
  const ids = await keywords(repository, searchFile, call.words, filters);
  const items = repository.items(ids);
  await evaluateConditions(
    repository,
    items.filter((item) => item.status === 'open').map((item) => item.id),
  );
}

async function keywords(
  repository: BacklogRepository,
  searchFile: string,
  words: string,
  filters: BacklogFilters,
): Promise<number[]> {
  if (repository.latestVersion() === 0) return [];
  // everyWord ranks by keywords alone and never calls the model.
  const model = embeddingModel(undefined);
  const { contract } = searchIndex({
    directory: dirname(searchFile),
    model,
  }).vectorizer;
  using database = open(searchFile, { readOnly: true });
  const { everyWord } = searchRetrievers({ database, contract, model });
  const passages = database
    .prepare(`SELECT count(*) AS count FROM "${contract.passages}"`)
    .get();
  if (!passages) throw new Error('Could not count the passages.');
  const found = await everyWord.retrieve(words, {
    filter: filterOf(filters),
    topK: readNumber(passages, 'count'),
  });
  return found.passages.map(({ passage }) => Number(passage.source));
}

/** commands.ts listReady. */
async function ready(repository: BacklogRepository, current: GitRepository) {
  const items = repository.list({
    repositoryId: repository.registerRepository(current).id,
    status: 'open',
  });
  const conditions = await evaluateConditions(
    repository,
    items.map((item) => item.id),
  );
  repository.conditions.markReady(
    items.map((item) => item.id),
    items
      .filter(
        (item) => readinessOf(item, conditions.get(item.id) ?? []) === 'ready',
      )
      .map((item) => item.id),
  );
}

/** commands.ts resolveFilters with no flag: the current repository. */
function scopeOf(
  repository: BacklogRepository,
  current: GitRepository,
): BacklogFilters {
  return {
    kind: undefined,
    workType: undefined,
    repositoryId: repository.registerRepository(current).id,
    status: undefined,
  };
}

/** commands.ts evaluateConditions. */
function evaluateConditions(
  repository: BacklogRepository,
  itemIds: readonly number[],
): Promise<Map<number, Condition[]>> {
  return new ConditionEvaluator(repository.conditions, {
    refresh: true,
  }).evaluate(itemIds);
}

/**
 * Copied from packages/search/src/backlog-search.ts filterOf, which the
 * package does not export: the filters as a filter on the metadata that each
 * passage carries. Mirror a fix of either copy in the other.
 */
function filterOf(filters: BacklogFilters): Filter {
  const metadata = {
    repository_id: filters.repositoryId,
    kind: filters.kind,
    work_type: filters.workType,
    status: filters.status,
  };
  return {
    operator: 'AND',
    conditions: Object.entries(metadata).flatMap(([column, value]) =>
      value === undefined
        ? []
        : [{ field: `metadata.${column}`, operator: '==' as const, value }],
    ),
  };
}
