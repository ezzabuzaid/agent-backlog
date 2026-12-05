import { resolve } from 'node:path';

import { subDays } from 'date-fns';

import type {
  Backlog,
  BacklogFilters,
  BacklogItem,
  Condition,
  ConditionInput,
  GitRepository,
  ItemAction,
  ItemSearch,
  ReadyEntry,
  SessionWrite,
  UpdateBacklogItem,
} from '@agent-backlog/backlog';
import { STATS_WINDOW_DAYS, readinessOf } from '@agent-backlog/backlog';
import {
  GitRepositoryRequiredError,
  resolveCurrentGitRepository,
} from '@agent-backlog/git-repository';
import { ConditionEvaluator } from '@agent-backlog/readiness';

import type { CliArguments, CliCommand } from './arguments.ts';
import { runDoctor } from './doctor.ts';
import { exploreBacklog } from './explorer.ts';
import {
  printDecisions,
  printItem,
  printItemWithConditions,
  printItems,
  printMovedRepository,
  printReady,
  printRepositories,
  printSessionItems,
  printStats,
} from './presentation.ts';
import {
  confirmRemoval,
  resolveId,
  resolveKind,
  resolveOptionalKind,
  resolveOptionalStatus,
  resolveOptionalWorkType,
  resolveText,
  resolveTitle,
  resolveWorkType,
} from './prompts.ts';

interface CommandContext {
  arguments: CliArguments;
  command: Exclude<CliCommand, 'serve'>;
  /** The local database, or the server of AGENT_BACKLOG_URL. */
  repository: Backlog;
  /** The searches of the same backlog's index. */
  search: ItemSearch;
}

interface SessionContext extends CommandContext {
  /** The Claude Code session that runs the CLI; none outside Claude Code. */
  session: string | undefined;
}

const SIMILAR_LIMIT = 10;

export async function runCommand(
  commandContext: CommandContext,
): Promise<void> {
  const context: SessionContext = {
    ...commandContext,
    session: process.env.CLAUDE_CODE_SESSION_ID || undefined,
  };
  switch (context.command) {
    case 'add':
      await addItem(context);
      return;
    case 'doctor':
      if (
        !(await runDoctor(
          context.repository,
          context.arguments.values.json ?? false,
        ))
      ) {
        process.exitCode = 1;
      }
      return;
    case 'explore':
      await exploreItems(context);
      return;
    case 'list':
      await listItems(context);
      return;
    case 'repos':
      await runRepositoriesCommand(context);
      return;
    case 'show':
      await showItem(context, resolveId(context.arguments.operands[0]));
      return;
    case 'stats':
      await showStats(context);
      return;
    case 'update':
      await updateItem(context);
      return;
    case 'done':
      await setItemStatus(context, 'done');
      return;
    case 'reopen':
      await setItemStatus(context, 'reopen');
      return;
    case 'remove':
      await removeItem(context);
      return;
    case 'wait':
      await addConditions(context);
      return;
    case 'ask':
      await askQuestion(context);
      return;
    case 'decide':
      await recordDecision(context);
      return;
    case 'met':
      await markMet(context);
      return;
    case 'ready':
      await listReady(context);
      return;
    case 'decisions':
      await listDecisions(context);
  }
}

/** The write as an event of the session that runs the CLI, if one does. */
function writtenBy(
  { session }: SessionContext,
  action: ItemAction,
): SessionWrite | undefined {
  return session === undefined ? undefined : { session, action };
}

async function addItem(context: SessionContext) {
  const { arguments: args, repository } = context;
  const title = await resolveTitle(args.operands[0] ?? args.values.title);
  const kind = await resolveKind(args.values.kind);
  const workType = await resolveWorkType(args.values.workType);
  const target = args.values.repo
    ? await repository.getRepository(args.values.repo)
    : resolveCurrentGitRepository();
  const conditions = await resolveConditions(args, repository);
  const item = await repository.create(
    target,
    {
      title,
      kind,
      workType,
      description: args.values.description,
      source: args.values.source,
    },
    conditions,
    writtenBy(context, 'add'),
  );
  await showItem(context, item.id);
}

async function addConditions(context: SessionContext) {
  const { arguments: args, repository } = context;
  const id = resolveId(args.operands[0]);
  await repository.get(id);
  const conditions = await resolveConditions(args, repository);
  if (conditions.length === 0) {
    throw new Error(
      'Give a condition: --after <id>, --published <package@range>, --clean <repo:glob> or --until <text>.',
    );
  }
  await repository.conditions.add(id, conditions, writtenBy(context, 'wait'));
  await showItem(context, id);
}

async function askQuestion(context: SessionContext) {
  const { arguments: args, repository } = context;
  const id = resolveId(args.operands[0]);
  await repository.get(id);
  const question = await resolveText(args.operands[1], 'A question');
  await repository.conditions.add(
    id,
    [{ kind: 'decision', question }],
    writtenBy(context, 'ask'),
  );
  await showItem(context, id);
}

async function recordDecision(context: SessionContext) {
  const { arguments: args, repository } = context;
  const id = resolveId(args.operands[0]);
  await repository.get(id);
  const answer = await resolveText(args.operands[1], 'An answer');
  await repository.conditions.answer(id, answer, writtenBy(context, 'decide'));
  await showItem(context, id);
}

async function markMet(context: SessionContext) {
  const { arguments: args, repository } = context;
  const conditionId = resolveConditionId(args.operands[0]);
  const note = await resolveText(args.values.note, 'A note');
  const itemId = await repository.conditions.markMet(
    conditionId,
    note,
    writtenBy(context, 'met'),
  );
  await showItem(context, itemId);
}

async function listReady({ arguments: args, repository }: CommandContext) {
  const items = await repository.list({
    repositoryId: await resolveRepositoryScope(args, repository),
    status: 'open',
  });
  const conditions = await evaluateConditions(
    repository,
    items.map((item) => item.id),
  );
  const evaluated = items.map((item) => {
    const itemConditions = conditions.get(item.id) ?? [];
    return {
      item,
      conditions: itemConditions,
      readiness: readinessOf(item, itemConditions),
    };
  });
  const newlyReady = await repository.conditions.markReady(
    items.map((item) => item.id),
    evaluated
      .filter((entry) => entry.readiness === 'ready')
      .map((entry) => entry.item.id),
  );
  const entries = evaluated.flatMap(
    ({ item, conditions: itemConditions, readiness }): ReadyEntry[] => {
      if (readiness === 'ready') {
        return [
          { ...item, readiness, newlyReady: newlyReady.includes(item.id) },
        ];
      }
      if (readiness === 'unknown') {
        return [
          {
            ...item,
            readiness,
            unknownConditions: itemConditions.filter(
              (condition) => condition.state === 'unknown',
            ),
          },
        ];
      }
      return [];
    },
  );
  printReady(entries, args.values.json ?? false);
}

async function listDecisions({ arguments: args, repository }: CommandContext) {
  printDecisions(
    await repository.conditions.openDecisions(
      await resolveRepositoryScope(args, repository),
    ),
    args.values.json ?? false,
  );
}

async function listItems(context: CommandContext) {
  const { arguments: args, repository } = context;
  if (args.values.session !== undefined) {
    await listSessionItems(context, args.values.session);
    return;
  }
  // --ids names items of any repository, so the current one is no default scope.
  const items = await matchingItems(
    context,
    await resolveFilters(args, repository, args.values.ids !== undefined),
  )();
  const conditions = await evaluateConditions(
    repository,
    items.filter((item) => item.status === 'open').map((item) => item.id),
  );
  printItems(
    items.map((item) => ({
      ...item,
      readiness: readinessOf(item, conditions.get(item.id) ?? []),
    })),
    args.values.json ?? false,
  );
}

/** The items that a session wrote, each with the session's writes to it. */
async function listSessionItems(
  { arguments: args, repository }: CommandContext,
  session: string,
) {
  if (!session.trim()) throw new Error('--session takes a session id.');
  if (args.values.search !== undefined || args.values.similar !== undefined) {
    throw new Error('Use either --session or a search, not both.');
  }
  if (args.values.ids !== undefined) {
    throw new Error('Use either --session or --ids, not both.');
  }
  const items = await repository.listWrittenBy(
    session,
    await resolveFilters(args, repository),
  );
  const conditions = await evaluateConditions(
    repository,
    items.filter((item) => item.status === 'open').map((item) => item.id),
  );
  const events = await repository.eventsOf(
    session,
    items.map((item) => item.id),
  );
  printSessionItems(
    items.map((item) => ({
      ...item,
      readiness: readinessOf(item, conditions.get(item.id) ?? []),
      sessionEvents: events[item.id] ?? [],
    })),
    args.values.json ?? false,
  );
}

async function exploreItems(context: CommandContext) {
  const { arguments: args, repository } = context;
  await exploreBacklog(
    repository,
    matchingItems(context, await resolveFilters(args, repository, true)),
  );
}

/**
 * The items that the filters and the ids of --ids, the words of --search or
 * the text of --similar select; a search gives them best match first. Each
 * call searches again, so it sees every write before it.
 */
function matchingItems(
  context: CommandContext,
  filters: BacklogFilters,
): () => Promise<BacklogItem[]> {
  const { arguments: args, repository, search } = context;
  const words = args.values.search?.trim();
  const similar = args.values.similar?.trim();
  if (words && similar) {
    throw new Error('Use either --search or --similar, not both.');
  }
  if (args.values.limit !== undefined && !similar) {
    throw new Error('--limit counts the items of --similar; give --similar.');
  }
  if (args.values.ids !== undefined) {
    if (words || similar) {
      throw new Error('Use either --ids or a search, not both.');
    }
    const ids = resolveIds(args.values.ids);
    return async () => await repository.listIds(ids, filters);
  }
  const limit = resolveLimit(args.values.limit);
  if (words) {
    return async () =>
      await repository.items(await search.keywords(words, filters));
  }
  if (similar) {
    return async () => {
      const found = await search.similar(similar, filters, limit);
      if (found.found === 'by words') {
        const { warning } = found;
        process.stderr.write(
          `${warning.name} [${warning.code}]: ${warning.message}\n`,
        );
      }
      return await repository.items(found.ids);
    };
  }
  return async () => await repository.list(filters);
}

function resolveIds(value: string): number[] {
  return value.split(',').map((part) => {
    const id = Number(part.trim());
    if (!part.trim() || !Number.isSafeInteger(id) || id <= 0) {
      throw new Error(
        `--ids takes positive item ids separated by commas; got "${value}".`,
      );
    }
    return id;
  });
}

function resolveLimit(value?: string): number {
  if (value === undefined) return SIMILAR_LIMIT;
  const limit = Number(value);
  if (!Number.isSafeInteger(limit) || limit <= 0) {
    throw new Error(`--limit takes a positive whole number; got "${value}".`);
  }
  return limit;
}

async function runRepositoriesCommand(context: CommandContext) {
  const [subcommand, ...operands] = context.arguments.operands;
  if (subcommand === undefined) {
    await listRepositories(context);
    return;
  }
  if (subcommand !== 'move') {
    throw new Error(
      `Unknown repos subcommand "${subcommand}"; use repos move.`,
    );
  }
  await moveRepository(context, operands);
}

async function listRepositories({
  arguments: args,
  repository,
}: CommandContext) {
  printRepositories(
    await repository.listRepositories(),
    args.values.json ?? false,
  );
}

async function moveRepository(
  { arguments: args, repository }: CommandContext,
  operands: string[],
) {
  const [selector, folder] = operands;
  if (selector === undefined || folder === undefined || operands.length > 2) {
    throw new Error('Usage: agent-backlog repos move <name|id> <new folder>');
  }
  const moved = await repository.moveRepository(
    selector,
    resolveCheckout(folder),
  );
  printMovedRepository(moved, args.values.json ?? false);
}

function resolveCheckout(folder: string): GitRepository {
  try {
    return resolveCurrentGitRepository(resolve(folder));
  } catch (error) {
    if (!(error instanceof GitRepositoryRequiredError)) throw error;
    throw new Error(`"${folder}" is not a Git checkout.`, { cause: error });
  }
}

async function showItem(
  { arguments: args, repository }: CommandContext,
  id: number,
) {
  const item = await repository.get(id);
  const conditions = (await evaluateConditions(repository, [id])).get(id) ?? [];
  printItemWithConditions(
    item,
    readinessOf(item, conditions),
    conditions,
    args.values.json ?? false,
  );
}

async function showStats({ arguments: args, repository }: CommandContext) {
  const sinceMs = subDays(new Date(), STATS_WINDOW_DAYS).getTime();
  const stats = await repository.stats(
    await resolveRepositoryScope(args, repository),
    sinceMs,
  );
  printStats(stats, args.values.json ?? false);
}

async function updateItem(context: SessionContext) {
  const { arguments: args, repository } = context;
  const id = resolveId(args.operands[0]);
  const input: UpdateBacklogItem = {
    repositoryId: args.values.repo
      ? (await repository.getRepository(args.values.repo)).id
      : undefined,
    title: args.values.title,
    description: args.values.description,
    kind: resolveOptionalKind(args.values.kind),
    workType: resolveOptionalWorkType(args.values.workType),
    source: args.values.source,
  };
  const item = await repository.update(id, input, writtenBy(context, 'update'));
  printItem(item, args.values.json ?? false);
}

async function setItemStatus(
  context: SessionContext,
  action: 'done' | 'reopen',
) {
  const { arguments: args, repository } = context;
  const id = resolveId(args.operands[0]);
  const item = await repository.setStatus(
    id,
    action === 'done' ? 'done' : 'open',
    writtenBy(context, action),
  );
  printItem(item, args.values.json ?? false);
}

async function removeItem(context: SessionContext) {
  const { arguments: args, repository } = context;
  const id = resolveId(args.operands[0]);
  const existing = await repository.get(id);
  const confirmed = args.values.yes || (await confirmRemoval(existing.title));

  if (!confirmed) return;

  const item = await repository.remove(id, writtenBy(context, 'remove'));
  printItem(item, args.values.json ?? false);
}

function evaluateConditions(
  repository: Backlog,
  itemIds: readonly number[],
): Promise<Map<number, Condition[]>> {
  return new ConditionEvaluator(repository.conditions, {
    refresh: true,
  }).evaluate(itemIds);
}

async function resolveFilters(
  args: CliArguments,
  repository: Backlog,
  allRepositoriesByDefault = false,
): Promise<BacklogFilters> {
  return {
    kind: resolveOptionalKind(args.values.kind),
    workType: resolveOptionalWorkType(args.values.workType),
    repositoryId: await resolveRepositoryScope(
      args,
      repository,
      allRepositoriesByDefault,
    ),
    status: resolveOptionalStatus(args.values.status),
  };
}

async function resolveRepositoryScope(
  args: CliArguments,
  repository: Backlog,
  allRepositoriesByDefault = false,
): Promise<number | undefined> {
  if (args.values.allRepos && args.values.repo) {
    throw new Error('Use either --all-repos or --repo, not both.');
  }

  if (args.values.repo) {
    return (await repository.getRepository(args.values.repo)).id;
  }

  if (!args.values.allRepos && !allRepositoriesByDefault) {
    return (await repository.registerRepository(resolveCurrentGitRepository()))
      .id;
  }

  return undefined;
}

/**
 * The conditions of --after, --published, --clean and --until: an item of
 * --after and a repository of --clean must exist.
 */
async function resolveConditions(
  args: CliArguments,
  repository: Backlog,
): Promise<ConditionInput[]> {
  const after = await Promise.all(
    (args.values.after ?? []).map(async (value): Promise<ConditionInput> => {
      const blockingItemId = resolveId(value.replace(/^#/, ''));
      await repository.get(blockingItemId);
      return { kind: 'blocked-by', blockingItemId };
    }),
  );
  const published = (args.values.published ?? []).map(
    (value): ConditionInput => {
      const separator = value.lastIndexOf('@');
      if (separator <= 0 || separator === value.length - 1) {
        throw new Error(
          `--published takes package@range, for example @zukhruf/docker@>=0.8.11; got "${value}".`,
        );
      }
      return {
        kind: 'published',
        packageName: value.slice(0, separator),
        range: value.slice(separator + 1),
      };
    },
  );
  const clean = await Promise.all(
    (args.values.clean ?? []).map(async (value): Promise<ConditionInput> => {
      const separator = value.indexOf(':');
      if (separator <= 0 || separator === value.length - 1) {
        throw new Error(
          `--clean takes repo:glob, for example deepagents:apps/docs/**; got "${value}".`,
        );
      }
      const target = await repository.getRepository(value.slice(0, separator));
      return {
        kind: 'clean',
        repositoryId: target.id,
        glob: value.slice(separator + 1),
      };
    }),
  );
  const until = (args.values.until ?? []).map((value): ConditionInput => {
    if (!value.trim()) throw new Error('--until takes the text of an event.');
    return { kind: 'until', text: value };
  });
  return [...after, ...published, ...clean, ...until];
}

function resolveConditionId(value?: string): number {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new Error('A positive condition ID is required.');
  }
  return id;
}
