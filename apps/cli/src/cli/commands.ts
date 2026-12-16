import { resolve } from 'node:path';

import type { Command, OptionValues } from '@commander-js/extra-typings';
import { subDays } from 'date-fns';

import type {
  Backlog,
  BacklogFilters,
  BacklogItem,
  BacklogKind,
  BacklogStatus,
  Condition,
  ConditionInput,
  GitRepository,
  ItemAction,
  ItemSearch,
  ReadyEntry,
  SessionWrite,
  UpdateBacklogItem,
  WorkType,
} from '@agent-backlog/backlog';
import { STATS_WINDOW_DAYS, readinessOf } from '@agent-backlog/backlog';
import {
  GitRepositoryRequiredError,
  resolveCurrentGitRepository,
} from '@agent-backlog/git-repository';
import { ConditionEvaluator } from '@agent-backlog/readiness';

import {
  type CommandNode,
  type GlobalOptions,
  backlogCommand,
  standaloneCommand,
} from './command-layer.ts';
import { runDoctor } from './doctor.ts';
import { invalidArguments } from './errors.ts';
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
import { DEFAULT_PORT, serve } from './serve.ts';
import {
  collect,
  parseConditionId,
  parseIds,
  parseItemId,
  parseKind,
  parseLimit,
  parsePort,
  parseStatus,
  parseWorkType,
} from './values.ts';

const SIMILAR_LIMIT = 10;

/** What a handler reads of its run: the backlog, the --json mode, the session. */
interface Session {
  readonly repository: Backlog;
  readonly search: ItemSearch;
  readonly modes: { readonly json: boolean };
  readonly session: string | undefined;
}

// The option groups that several commands declare, each with today's
// spellings.

function withScope<Args extends unknown[], Opts extends OptionValues>(
  command: Command<Args, Opts, GlobalOptions>,
) {
  return command
    .option('-r, --repo <name|id>', 'Select a registered repository')
    .option('--all-repos', 'Include every registered repository');
}

function withFilters<Args extends unknown[], Opts extends OptionValues>(
  command: Command<Args, Opts, GlobalOptions>,
) {
  return withScope(command)
    .option('-k, --kind <kind>', 'Item kind', parseKind)
    .option(
      '-w, --work-type <type>',
      'How the work entered the system',
      parseWorkType,
    )
    .option('--status <status>', 'open | done', parseStatus);
}

function withSearch<Args extends unknown[], Opts extends OptionValues>(
  command: Command<Args, Opts, GlobalOptions>,
) {
  return command
    .option('--search <query>', 'Items containing every word')
    .option(
      '--similar <text>',
      'Items most like the text, by meaning and words',
    )
    .option(
      '--limit <n>',
      `How many --similar items (default ${SIMILAR_LIMIT})`,
      parseLimit,
    )
    .option(
      '--ids <id,...>',
      'Only the items of these ids that exist, any repository unless --repo',
      parseIds,
    );
}

function withConditions<Args extends unknown[], Opts extends OptionValues>(
  command: Command<Args, Opts, GlobalOptions>,
) {
  const none: string[] = [];
  return command
    .option('--after <id>', 'Another item must be done', collect, none)
    .option(
      '--published <pkg@range>',
      'npm must have a version in the range',
      collect,
      none,
    )
    .option(
      '--clean <repo:glob>',
      'The repository has no uncommitted file there',
      collect,
      none,
    )
    .option(
      '--until <text>',
      'An event; mark it met with met --note',
      collect,
      none,
    );
}

/**
 * The commands of agent-backlog. Each declares its operands, its own options
 * (any other option is unknown to it) and its consent; the
 * command layer gives each the same modes, prompts, errors and output.
 */
export const COMMANDS: readonly CommandNode[] = [
  backlogCommand({
    name: 'add',
    summary: 'Add an item',
    consent: 'ordinary',
    access: 'read-write',
    declare: (command) =>
      withConditions(
        command
          .argument('[title]', 'The title of the item')
          .option('-t, --title <text>', 'The title of the item')
          .option('-k, --kind <kind>', 'Item kind', parseKind)
          .option(
            '-w, --work-type <type>',
            'How the work entered the system',
            parseWorkType,
          )
          .option('-d, --description <text>', 'Full context')
          .option('-s, --source <text>', 'Agent, task, or session reference')
          .option(
            '-r, --repo <name|id>',
            'File it under a registered repository',
          ),
      ),
    async run(invocation) {
      const { operands, options, prompts, repository } = invocation;
      const title = operands[0] ?? options.title;
      prompts.requireInputs([
        [['--title', '<title>'], title?.trim() ? title : undefined],
        [['--kind', '<kind>'], options.kind],
        [['--work-type', '<work-type>'], options.workType],
      ]);
      const item = {
        title: await prompts.title(title),
        kind: await prompts.kind(options.kind),
        workType: await prompts.workType(options.workType),
        description: options.description,
        source: options.source,
      };
      const target = options.repo
        ? await repository.getRepository(options.repo)
        : resolveCurrentGitRepository();
      const created = await repository.create(
        target,
        item,
        await resolveConditions(options, repository),
        writtenBy(invocation, 'add'),
      );
      await showItem(invocation, created.id);
    },
  }),
  backlogCommand({
    name: 'doctor',
    summary: 'Check the installation',
    consent: 'ordinary',
    access: 'read-only',
    declare: (command) => command,
    async run({ repository, modes }) {
      if (!(await runDoctor(repository, modes.json))) process.exitCode = 1;
    },
  }),
  backlogCommand({
    name: 'explore',
    summary: 'Explore all repositories',
    consent: 'ordinary',
    access: 'read-write',
    declare: (command) => withSearch(withFilters(command)),
    async run(invocation) {
      const { options, prompts, repository } = invocation;
      prompts.requireTerminal(['list']);
      await exploreBacklog(
        repository,
        matchingItems(
          invocation,
          options,
          await resolveFilters(options, repository, true),
        ),
      );
    },
  }),
  backlogCommand({
    name: 'list',
    summary: 'List the backlog',
    consent: 'ordinary',
    access: 'read-write',
    declare: (command) =>
      withSearch(withFilters(command)).option(
        '--session <id>',
        'Items a Claude Code session wrote, any status, with its writes (sessionEvents in --json)',
      ),
    async run(invocation) {
      const { options, repository, modes } = invocation;
      if (options.session !== undefined) {
        await listSessionItems(invocation, options, options.session);
        return;
      }
      // --ids names items of any repository, so the current one is no default scope.
      const items = await matchingItems(
        invocation,
        options,
        await resolveFilters(options, repository, options.ids !== undefined),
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
        modes.json,
      );
    },
  }),
  backlogCommand({
    name: 'repos',
    summary: 'List repositories',
    consent: 'ordinary',
    access: 'read-write',
    declare: (command) => command,
    async run({ repository, modes }) {
      printRepositories(await repository.listRepositories(), modes.json);
    },
    commands: [
      backlogCommand({
        name: 'move',
        summary: 'Point a repository at its new folder',
        consent: 'ordinary',
        access: 'read-write',
        declare: (command) =>
          command
            .argument('<name|id>', 'The repository')
            .argument('<new folder>', 'Its Git checkout now'),
        async run({ operands: [selector, folder], repository, modes }) {
          const moved = await repository.moveRepository(
            selector,
            resolveCheckout(folder),
          );
          printMovedRepository(moved, modes.json);
        },
      }),
    ],
  }),
  backlogCommand({
    name: 'show',
    summary: 'Show an item',
    consent: 'ordinary',
    access: 'read-write',
    declare: (command) => command.argument('<id>', 'Item ID', parseItemId),
    async run(invocation) {
      await showItem(invocation, invocation.operands[0]);
    },
  }),
  backlogCommand({
    name: 'stats',
    summary: 'Show work distribution stats',
    consent: 'ordinary',
    access: 'read-write',
    declare: (command) => withScope(command),
    async run({ options, repository, modes }) {
      const sinceMs = subDays(new Date(), STATS_WINDOW_DAYS).getTime();
      const stats = await repository.stats(
        await resolveRepositoryScope(options, repository),
        sinceMs,
      );
      printStats(stats, modes.json);
    },
  }),
  backlogCommand({
    name: 'update',
    summary: 'Update an item',
    consent: 'ordinary',
    access: 'read-write',
    declare: (command) =>
      command
        .argument('<id>', 'Item ID', parseItemId)
        .option('-t, --title <text>', 'Updated title')
        .option('-d, --description <text>', 'Full context')
        .option('-s, --source <text>', 'Agent, task, or session reference')
        .option('-k, --kind <kind>', 'Item kind', parseKind)
        .option(
          '-w, --work-type <type>',
          'How the work entered the system',
          parseWorkType,
        )
        .option('-r, --repo <name|id>', 'Move the item to this repository'),
    async run(invocation) {
      const { operands, options, repository, modes } = invocation;
      const input: UpdateBacklogItem = {
        repositoryId: options.repo
          ? (await repository.getRepository(options.repo)).id
          : undefined,
        title: options.title,
        description: options.description,
        kind: options.kind,
        workType: options.workType,
        source: options.source,
      };
      const item = await repository.update(
        operands[0],
        input,
        writtenBy(invocation, 'update'),
      );
      printItem(item, modes.json);
    },
  }),
  backlogCommand({
    name: 'done',
    summary: 'Mark an item done',
    consent: 'ordinary',
    access: 'read-write',
    declare: (command) => command.argument('<id>', 'Item ID', parseItemId),
    async run(invocation) {
      await setItemStatus(invocation, invocation.operands[0], 'done');
    },
  }),
  backlogCommand({
    name: 'reopen',
    summary: 'Reopen an item',
    consent: 'ordinary',
    access: 'read-write',
    declare: (command) => command.argument('<id>', 'Item ID', parseItemId),
    async run(invocation) {
      await setItemStatus(invocation, invocation.operands[0], 'open');
    },
  }),
  backlogCommand({
    name: 'remove',
    summary: 'Remove an item',
    consent: 'destructive',
    access: 'read-write',
    declare: (command) => command.argument('<id>', 'Item ID', parseItemId),
    async run(invocation) {
      const { operands, repository, modes, confirm } = invocation;
      const [id] = operands;
      const existing = await repository.get(id);
      await confirm({
        message: `Remove "${existing.title}"?`,
        effects: [
          `Removes item #${id} "${existing.title}" and its conditions.`,
        ],
      });
      const item = await repository.remove(id, writtenBy(invocation, 'remove'));
      printItem(item, modes.json);
    },
  }),
  backlogCommand({
    name: 'wait',
    summary: 'Add a condition to an item',
    consent: 'ordinary',
    access: 'read-write',
    declare: (command) =>
      withConditions(command.argument('<id>', 'Item ID', parseItemId)),
    async run(invocation) {
      const { operands, options, repository } = invocation;
      const [id] = operands;
      await repository.get(id);
      const conditions = await resolveConditions(options, repository);
      if (conditions.length === 0) {
        throw invalidArguments(
          'Give a condition: --after <id>, --published <package@range>, --clean <repo:glob> or --until <text>.',
          '--after',
          '--published',
          '--clean',
          '--until',
        );
      }
      await repository.conditions.add(
        id,
        conditions,
        writtenBy(invocation, 'wait'),
      );
      await showItem(invocation, id);
    },
  }),
  backlogCommand({
    name: 'ask',
    summary: 'Ask the user a question about an item',
    consent: 'ordinary',
    access: 'read-write',
    declare: (command) =>
      command
        .argument('<id>', 'Item ID', parseItemId)
        .argument('[question]', 'The question'),
    async run(invocation) {
      const { operands, prompts, repository } = invocation;
      const [id, given] = operands;
      await repository.get(id);
      const question = await prompts.text(given, 'A question', ['<question>']);
      await repository.conditions.add(
        id,
        [{ kind: 'decision', question }],
        writtenBy(invocation, 'ask'),
      );
      await showItem(invocation, id);
    },
  }),
  backlogCommand({
    name: 'decide',
    summary: 'Answer a question',
    consent: 'ordinary',
    access: 'read-write',
    declare: (command) =>
      command
        .argument('<id>', 'Item ID', parseItemId)
        .argument('[answer]', 'The answer'),
    async run(invocation) {
      const { operands, prompts, repository } = invocation;
      const [id, given] = operands;
      await repository.get(id);
      const answer = await prompts.text(given, 'An answer', ['<answer>']);
      await repository.conditions.answer(
        id,
        answer,
        writtenBy(invocation, 'decide'),
      );
      await showItem(invocation, id);
    },
  }),
  backlogCommand({
    name: 'met',
    summary: 'Mark an until condition met',
    consent: 'ordinary',
    access: 'read-write',
    declare: (command) =>
      command
        .argument('<until-condition-id>', 'Condition ID', parseConditionId)
        .option('--note <text>', 'Why the until condition is met'),
    async run(invocation) {
      const { operands, options, prompts, repository } = invocation;
      const note = await prompts.text(options.note, 'A note', [
        '--note',
        '<text>',
      ]);
      const itemId = await repository.conditions.markMet(
        operands[0],
        note,
        writtenBy(invocation, 'met'),
      );
      await showItem(invocation, itemId);
    },
  }),
  backlogCommand({
    name: 'ready',
    summary: 'List the items that are ready',
    consent: 'ordinary',
    access: 'read-write',
    declare: (command) => withScope(command),
    async run({ options, repository, modes }) {
      await listReady(options, repository, modes.json);
    },
  }),
  backlogCommand({
    name: 'decisions',
    summary: 'List the questions for the user',
    consent: 'ordinary',
    access: 'read-write',
    declare: (command) => withScope(command),
    async run({ options, repository, modes }) {
      printDecisions(
        await repository.conditions.openDecisions(
          await resolveRepositoryScope(options, repository),
        ),
        modes.json,
      );
    },
  }),
  standaloneCommand({
    name: 'serve',
    summary: 'Serve the database of this machine over HTTP',
    consent: 'ordinary',
    declare: (command) =>
      command.option(
        '--port <n>',
        `The port on 127.0.0.1 (default ${DEFAULT_PORT}; 0 for any free port)`,
        parsePort,
      ),
    async run({ options }) {
      await serve(options.port ?? DEFAULT_PORT);
    },
  }),
];

/** The write as an event of the session that runs the CLI, if one does. */
function writtenBy(
  { session }: Session,
  action: ItemAction,
): SessionWrite | undefined {
  return session === undefined ? undefined : { session, action };
}

async function listReady(
  options: ScopeOptions,
  repository: Backlog,
  json: boolean,
) {
  const items = await repository.list({
    repositoryId: await resolveRepositoryScope(options, repository),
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
  printReady(entries, json);
}

interface ScopeOptions {
  readonly repo?: string;
  readonly allRepos?: true;
}

interface FilterOptions extends ScopeOptions {
  readonly kind?: BacklogKind;
  readonly workType?: WorkType;
  readonly status?: BacklogStatus;
}

interface SearchOptions {
  readonly search?: string;
  readonly similar?: string;
  readonly limit?: number;
  readonly ids?: number[];
}

/** The items that a session wrote, each with the session's writes to it. */
async function listSessionItems(
  { repository, modes }: Session,
  options: FilterOptions & SearchOptions,
  session: string,
) {
  if (!session.trim()) {
    throw invalidArguments('--session takes a session id.', '--session');
  }
  if (options.search !== undefined || options.similar !== undefined) {
    throw invalidArguments(
      'Use either --session or a search, not both.',
      '--session',
      options.search === undefined ? '--similar' : '--search',
    );
  }
  if (options.ids !== undefined) {
    throw invalidArguments(
      'Use either --session or --ids, not both.',
      '--session',
      '--ids',
    );
  }
  const items = await repository.listWrittenBy(
    session,
    await resolveFilters(options, repository),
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
    modes.json,
  );
}

/**
 * The items that the filters and the ids of --ids, the words of --search or
 * the text of --similar select; a search gives them best match first. Each
 * call searches again, so it sees every write before it.
 */
function matchingItems(
  { repository, search }: Session,
  options: SearchOptions,
  filters: BacklogFilters,
): () => Promise<BacklogItem[]> {
  const words = options.search?.trim();
  const similar = options.similar?.trim();
  if (words && similar) {
    throw invalidArguments(
      'Use either --search or --similar, not both.',
      '--search',
      '--similar',
    );
  }
  if (options.limit !== undefined && !similar) {
    throw invalidArguments(
      '--limit counts the items of --similar; give --similar.',
      '--limit',
    );
  }
  if (options.ids !== undefined) {
    if (words || similar) {
      throw invalidArguments(
        'Use either --ids or a search, not both.',
        '--ids',
        words ? '--search' : '--similar',
      );
    }
    const ids = options.ids;
    return async () => await repository.listIds(ids, filters);
  }
  const limit = options.limit ?? SIMILAR_LIMIT;
  if (words) {
    return async () =>
      await repository.items(await search.keywords(words, filters));
  }
  if (similar) {
    return async () => {
      const found = await search.similar(similar, filters, limit);
      const { warning } = found;
      if (warning !== undefined) {
        process.stderr.write(
          `${warning.name} [${warning.code}]: ${warning.message}\n`,
        );
      }
      return await repository.items(found.ids);
    };
  }
  return async () => await repository.list(filters);
}

function resolveCheckout(folder: string): GitRepository {
  try {
    return resolveCurrentGitRepository(resolve(folder));
  } catch (error) {
    if (!(error instanceof GitRepositoryRequiredError)) throw error;
    throw invalidArguments(
      `"${folder}" is not a Git checkout.`,
      '<new folder>',
    );
  }
}

async function showItem({ repository, modes }: Session, id: number) {
  const item = await repository.get(id);
  const conditions = (await evaluateConditions(repository, [id])).get(id) ?? [];
  printItemWithConditions(
    item,
    readinessOf(item, conditions),
    conditions,
    modes.json,
  );
}

async function setItemStatus(
  invocation: Session,
  id: number,
  status: BacklogStatus,
) {
  const item = await invocation.repository.setStatus(
    id,
    status,
    writtenBy(invocation, status === 'done' ? 'done' : 'reopen'),
  );
  printItem(item, invocation.modes.json);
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
  options: FilterOptions,
  repository: Backlog,
  allRepositoriesByDefault = false,
): Promise<BacklogFilters> {
  return {
    kind: options.kind,
    workType: options.workType,
    repositoryId: await resolveRepositoryScope(
      options,
      repository,
      allRepositoriesByDefault,
    ),
    status: options.status,
  };
}

async function resolveRepositoryScope(
  options: ScopeOptions,
  repository: Backlog,
  allRepositoriesByDefault = false,
): Promise<number | undefined> {
  if (options.allRepos && options.repo) {
    throw invalidArguments(
      'Use either --all-repos or --repo, not both.',
      '--all-repos',
      '--repo',
    );
  }

  if (options.repo) {
    return (await repository.getRepository(options.repo)).id;
  }

  if (!options.allRepos && !allRepositoriesByDefault) {
    return (await repository.registerRepository(resolveCurrentGitRepository()))
      .id;
  }

  return undefined;
}

interface ConditionOptions {
  readonly after: readonly string[];
  readonly published: readonly string[];
  readonly clean: readonly string[];
  readonly until: readonly string[];
}

/**
 * The conditions of --after, --published, --clean and --until: an item of
 * --after and a repository of --clean must exist.
 */
async function resolveConditions(
  options: ConditionOptions,
  repository: Backlog,
): Promise<ConditionInput[]> {
  const after = await Promise.all(
    options.after.map(async (value): Promise<ConditionInput> => {
      const blockingItemId = parseItemId(value.replace(/^#/, ''));
      await repository.get(blockingItemId);
      return { kind: 'blocked-by', blockingItemId };
    }),
  );
  const published = options.published.map((value): ConditionInput => {
    const separator = value.lastIndexOf('@');
    if (separator <= 0 || separator === value.length - 1) {
      throw invalidArguments(
        `--published takes package@range, for example @zukhruf/docker@>=0.8.11; got "${value}".`,
        '--published',
      );
    }
    return {
      kind: 'published',
      packageName: value.slice(0, separator),
      range: value.slice(separator + 1),
    };
  });
  const clean = await Promise.all(
    options.clean.map(async (value): Promise<ConditionInput> => {
      const separator = value.indexOf(':');
      if (separator <= 0 || separator === value.length - 1) {
        throw invalidArguments(
          `--clean takes repo:glob, for example deepagents:apps/docs/**; got "${value}".`,
          '--clean',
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
  const until = options.until.map((value): ConditionInput => {
    if (!value.trim()) {
      throw invalidArguments('--until takes the text of an event.', '--until');
    }
    return { kind: 'until', text: value };
  });
  return [...after, ...published, ...clean, ...until];
}
