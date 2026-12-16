import { resolve } from 'node:path';

import type { Command, OptionValues } from '@commander-js/extra-typings';
import { subDays } from 'date-fns';

import type {
  Backlog,
  BacklogFilters,
  BacklogItem,
  BacklogKind,
  BacklogStats,
  BacklogStatus,
  Condition,
  ConditionInput,
  GitRepository,
  ItemAction,
  ItemSearch,
  Readiness,
  ReadyEntry,
  SessionWrite,
  StoredCondition,
  UpdateBacklogItem,
  WorkType,
} from '@agent-backlog/backlog';
import {
  ConditionAlreadyMetError,
  STATS_WINDOW_DAYS,
  readinessOf,
} from '@agent-backlog/backlog';
import {
  GitRepositoryRequiredError,
  resolveCurrentGitRepository,
} from '@agent-backlog/git-repository';
import { ConditionEvaluator } from '@agent-backlog/readiness';

import {
  type CommandNode,
  type GlobalOptions,
  type Renamed,
  type RepositoryScope,
  backlogCommand,
  commandGroup,
  standaloneCommand,
} from './command-layer.ts';
import { runDoctor } from './doctor.ts';
import {
  CliError,
  type NextCommand,
  invalidArguments,
  nextCommand,
} from './errors.ts';
import { exploreBacklog } from './explorer.ts';
import {
  type ListedCondition,
  conditionLabel,
  printConditions,
  printItem,
  printItemWithConditions,
  printItems,
  printJson,
  printPlanned,
  printReady,
  printRelinkedRepository,
  printRepositories,
  printSessionItems,
  printStats,
  printUnregistered,
} from './presentation.ts';
import { DEFAULT_PORT, serve } from './serve.ts';
import {
  collect,
  itemIds,
  parseConditionId,
  parseConditionKind,
  parseConditionState,
  parseItemId,
  parseKind,
  parseLimit,
  parsePort,
  parseReadinesses,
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

// The shapes of the --json results (vercel.com/design/cli, "Machine
// results"), as `help --json` names them.
const ITEM = 'Item: the fields of an item, its readiness and conditions';
const LIST_RESULT = (noun: string) =>
  `{ "${noun}": [...], "pagination": { "next": null } }`;
const MUTATION_RESULT = (noun: string, outcomes: string) =>
  `{ "${noun}": {...}, "outcome": ${outcomes}, "next": [{ "command", "argv" }] }`;

function itemFilters<Args extends unknown[], Opts extends OptionValues>(
  command: Command<Args, Opts, GlobalOptions>,
) {
  return command
    .option('--kind <KIND>', 'Item kind', parseKind)
    .option('--work-type <TYPE>', 'How the work entered', parseWorkType)
    .option('--status <STATUS>', 'open | done', parseStatus);
}

function itemSearch<Args extends unknown[], Opts extends OptionValues>(
  command: Command<Args, Opts, GlobalOptions>,
) {
  return command
    .option('-q, --query <TEXT>', 'Items containing every word')
    .option(
      '--similar <TEXT>',
      'Items most like the text, by meaning and words',
    );
}

function conditionOptions<Args extends unknown[], Opts extends OptionValues>(
  command: Command<Args, Opts, GlobalOptions>,
) {
  const none: string[] = [];
  const noIds: number[] = [];
  return command
    .option(
      '--blocked-by <ITEM>',
      'Other items that must be done, separated by commas',
      itemIds('--blocked-by'),
      noIds,
    )
    .option(
      '--published <PACKAGE@RANGE>',
      'npm must have a version in the range',
      collect,
      none,
    )
    .option(
      '--clean <REPOSITORY:GLOB>',
      'The repository has no uncommitted file there',
      collect,
      none,
    )
    .option(
      '--event <TEXT>',
      'An event; resolve it with conditions resolve --message',
      collect,
      none,
    )
    .option('--question <TEXT>', 'A question for the user to answer');
}

/** The command lines of the old grammar: each fails, naming its new path. */
export const RENAMED: Renamed = {
  list: ['items', 'list'],
  show: ['items', 'inspect'],
  add: ['items', 'create'],
  update: ['items', 'update'],
  done: ['items', 'complete'],
  reopen: ['items', 'reopen'],
  remove: ['items', 'delete'],
  stats: ['items', 'stats'],
  wait: ['conditions', 'add'],
  ask: ['conditions', 'add'],
  met: ['conditions', 'resolve'],
  decide: ['conditions', 'resolve'],
  decisions: ['conditions', 'list', '--kind', 'decision'],
  'repos move': ['repos', 'relink'],
};

/**
 * The commands of agent-backlog, `agent-backlog <noun> <verb>`
 * (vercel.com/design/cli, "Command grammar"). Each declares its operands,
 * its own options (any other option is unknown to it), its context and its
 * consent; the command layer gives each the same modes, prompts, errors and
 * output.
 */
export const COMMANDS: readonly CommandNode[] = [
  commandGroup({
    name: 'items',
    summary: 'The items of the backlog',
    commands: [
      backlogCommand({
        name: 'list',
        summary: 'List items',
        isDefault: true,
        context: 'repository',
        consent: 'ordinary',
        access: 'read-write',
        result: LIST_RESULT('items'),
        declare: (command) =>
          itemSearch(
            itemFilters(
              command.option(
                '--item <ITEM>',
                'Only these item IDs, separated by commas, in any repository unless --repository',
                itemIds('--item'),
              ),
            ),
          )
            .option(
              '--readiness <READINESS>',
              'ready, waiting, unknown or done, separated by commas',
              parseReadinesses,
            )
            .option(
              '--session <SESSION>',
              'Items a Claude Code session wrote, any status, with its writes (sessionEvents)',
            )
            .option(
              '-n, --limit <NUMBER>',
              `How many items (all, or ${SIMILAR_LIMIT} with --similar)`,
              parseLimit,
            ),
        async run(invocation) {
          const { options, context, modes } = invocation;
          // The options are checked before the scope can end the run.
          const selection = selectionOf(options);
          if (context.kind === 'unregistered') {
            listUnregistered(invocation, context.checkout, 'items');
            return;
          }
          const filters = {
            ...filtersOf(options),
            repositoryId: scopeId(context),
          };
          if (selection.kind === 'session') {
            await listSessionItems(
              invocation,
              selection.session,
              options,
              filters,
            );
            return;
          }
          const items = await matchingItems(invocation, selection, filters)();
          const conditions = await evaluateConditions(
            invocation.repository,
            items
              .filter((item) => item.status === 'open')
              .map((item) => item.id),
          );
          const listed = items
            .map((item) => ({
              ...item,
              readiness: readinessOf(item, conditions.get(item.id) ?? []),
            }))
            .filter((item) => inReadiness(options.readiness, item.readiness))
            .slice(0, selection.kind === 'similar' ? undefined : options.limit);
          if (modes.json) printJson(list('items', listed));
          else printItems(listed);
        },
      }),
      backlogCommand({
        name: 'inspect',
        summary: 'Show an item with its conditions',
        context: 'item',
        consent: 'ordinary',
        access: 'read-write',
        result: `{ "item": ${ITEM} }`,
        declare: (command) =>
          command.argument('<item>', 'Item ID', parseItemId),
        async run(invocation) {
          const view = await itemView(
            invocation.repository,
            invocation.operands[0],
          );
          if (invocation.modes.json) printJson({ item: view.json });
          else view.print();
        },
      }),
      backlogCommand({
        name: 'create',
        summary: 'Create an item',
        context: 'setup',
        consent: 'ordinary',
        access: 'read-write',
        result: MUTATION_RESULT('item', '"created"'),
        declare: (command) =>
          conditionOptions(
            command
              .option('--title <TEXT>', 'The title of the item')
              .option('--kind <KIND>', 'Item kind', parseKind)
              .option(
                '--work-type <TYPE>',
                'How the work entered',
                parseWorkType,
              )
              .option('--description <TEXT>', 'Full context')
              .option('--source <TEXT>', 'Agent, task, or session reference'),
          ),
        async run(invocation) {
          const { options, prompts, repository, context } = invocation;
          prompts.requireInputs([
            [
              ['--title', '<TEXT>'],
              options.title?.trim() ? options.title : undefined,
            ],
            [['--kind', '<KIND>'], options.kind],
            [['--work-type', '<TYPE>'], options.workType],
          ]);
          const item = {
            title: await prompts.title(options.title),
            kind: await prompts.kind(options.kind),
            workType: await prompts.workType(options.workType),
            description: options.description,
            source: options.source,
          };
          const created = await repository.create(
            context,
            item,
            await resolveConditions(options, repository),
            writtenBy(invocation, 'add'),
          );
          const view = await itemView(repository, created.id);
          if (invocation.modes.json) {
            printJson({
              item: view.json,
              outcome: 'created',
              next: [inspectItem(created.id)],
            });
          } else view.print();
        },
      }),
      backlogCommand({
        name: 'update',
        summary: 'Update the fields of an item',
        context: 'item',
        consent: 'ordinary',
        access: 'read-write',
        result: MUTATION_RESULT('item', '"updated" | "unchanged"'),
        declare: (command) =>
          command
            .argument('<item>', 'Item ID', parseItemId)
            .option('--title <TEXT>', 'The new title')
            .option('--description <TEXT>', 'Full context; "" clears it')
            .option(
              '--source <TEXT>',
              'Agent, task, or session reference; "" clears it',
            )
            .option('--kind <KIND>', 'Item kind', parseKind)
            .option('--work-type <TYPE>', 'How the work entered', parseWorkType)
            .option(
              '--repository <REPOSITORY>',
              'Move the item to this registered repository',
            ),
        async run(invocation) {
          const { operands, options, repository, modes } = invocation;
          const [id] = operands;
          const existing = await repository.get(id);
          const input: UpdateBacklogItem = {
            repositoryId: options.repository
              ? (await repository.getRepository(options.repository)).id
              : undefined,
            title: options.title,
            description: options.description,
            kind: options.kind,
            workType: options.workType,
            source: options.source,
          };
          const changes = changedFields(existing, input);
          const item = changes
            ? await repository.update(
                id,
                input,
                writtenBy(invocation, 'update'),
              )
            : existing;
          if (modes.json) {
            printJson({
              item,
              outcome: changes ? 'updated' : 'unchanged',
              next: [inspectItem(id)],
            });
          } else printItem(item);
        },
      }),
      backlogCommand({
        name: 'complete',
        summary: 'Mark an item done',
        context: 'item',
        consent: 'ordinary',
        access: 'read-write',
        result: MUTATION_RESULT('item', '"completed" | "unchanged"'),
        declare: (command) =>
          command.argument('<item>', 'Item ID', parseItemId),
        async run(invocation) {
          await setItemStatus(invocation, invocation.operands[0], 'done');
        },
      }),
      backlogCommand({
        name: 'reopen',
        summary: 'Reopen a done item',
        context: 'item',
        consent: 'ordinary',
        access: 'read-write',
        result: MUTATION_RESULT('item', '"reopened" | "unchanged"'),
        declare: (command) =>
          command.argument('<item>', 'Item ID', parseItemId),
        async run(invocation) {
          await setItemStatus(invocation, invocation.operands[0], 'open');
        },
      }),
      backlogCommand({
        name: 'delete',
        summary: 'Delete an item and its conditions',
        context: 'item',
        consent: 'severe',
        access: 'read-write',
        result: MUTATION_RESULT('item', '"deleted" | "planned"'),
        declare: (command) =>
          command
            .argument('<item>', 'Item ID', parseItemId)
            .option('--dry-run', 'Show what it would delete; change nothing'),
        async run(invocation) {
          const { operands, options, repository, modes, confirm } = invocation;
          const [id] = operands;
          const existing = await repository.get(id);
          const effects = [
            `Deletes item #${id} "${existing.title}" and its conditions; this cannot be undone.`,
          ];
          if (options.dryRun) {
            planned(modes.json, { item: existing }, effects);
            return;
          }
          await confirm({
            tier: 'severe',
            message: `Delete item ${id} "${existing.title}"? This cannot be undone.`,
            effects,
            target: String(id),
          });
          const item = await repository.remove(
            id,
            writtenBy(invocation, 'remove'),
          );
          if (modes.json) {
            printJson({
              item,
              outcome: 'deleted',
              next: [nextCommand(['items', 'list'])],
            });
          } else printItem(item);
        },
      }),
      backlogCommand({
        name: 'stats',
        summary: 'Show how the work is distributed',
        context: 'repository',
        consent: 'ordinary',
        access: 'read-write',
        result: '{ "stats": {...} }',
        declare: (command) => command,
        async run({ context, repository, modes }) {
          const sinceMs = subDays(new Date(), STATS_WINDOW_DAYS).getTime();
          const stats =
            context.kind === 'unregistered'
              ? noStats(sinceMs)
              : await repository.stats(scopeId(context), sinceMs);
          if (modes.json) printJson({ stats });
          else printStats(stats);
        },
      }),
    ],
  }),
  commandGroup({
    name: 'conditions',
    summary: 'The conditions that hold items back',
    commands: [
      backlogCommand({
        name: 'list',
        summary: 'List conditions with their state',
        isDefault: true,
        context: 'repository',
        consent: 'ordinary',
        access: 'read-write',
        result: LIST_RESULT('conditions'),
        declare: (command) =>
          command
            .option(
              '--item <ITEM>',
              'The conditions of these item IDs, separated by commas, open or done',
              itemIds('--item'),
            )
            .option(
              '--kind <KIND>',
              'blocked-by, published, clean, until or decision',
              parseConditionKind,
            )
            .option(
              '--state <STATE>',
              'met, not-met or unknown',
              parseConditionState,
            )
            .option('-n, --limit <NUMBER>', 'How many conditions', parseLimit),
        async run(invocation) {
          const { options, context, repository, modes } = invocation;
          if (context.kind === 'unregistered') {
            listUnregistered(invocation, context.checkout, 'conditions');
            return;
          }
          const repositoryId = scopeId(context);
          const items =
            options.item === undefined
              ? await repository.list({ repositoryId, status: 'open' })
              : await repository.listIds(options.item, { repositoryId });
          const { kind, state } = options;
          // Only published and clean conditions are checked by npm or Git.
          const refresh =
            kind === undefined || kind === 'published' || kind === 'clean';
          const evaluated = await new ConditionEvaluator(
            repository.conditions,
            {
              refresh,
            },
          ).evaluate(items.map((item) => item.id));
          const listed = items
            .flatMap((item) =>
              (evaluated.get(item.id) ?? []).map(
                (condition): ListedCondition => ({
                  ...condition,
                  itemTitle: item.title,
                  itemRepositoryName: item.repositoryName,
                }),
              ),
            )
            .filter(
              (condition) =>
                (kind === undefined || condition.kind === kind) &&
                (state === undefined || condition.state === state),
            )
            .slice(0, options.limit);
          if (modes.json) printJson(list('conditions', listed));
          else printConditions(listed);
        },
      }),
      backlogCommand({
        name: 'add',
        summary: 'Add conditions to an item',
        context: 'item',
        consent: 'ordinary',
        access: 'read-write',
        result:
          '{ "item": Item, "conditions": [added], "outcome": "added" | "unchanged", "next": [...] }',
        declare: (command) =>
          conditionOptions(command.argument('<item>', 'Item ID', parseItemId)),
        async run(invocation) {
          const { operands, options, repository, modes } = invocation;
          const [id] = operands;
          await repository.get(id);
          const conditions = await resolveConditions(options, repository);
          if (conditions.length === 0) {
            const inputs = [
              '--blocked-by <ITEM>',
              '--published <PACKAGE@RANGE>',
              '--clean <REPOSITORY:GLOB>',
              '--event <TEXT>',
              '--question <TEXT>',
            ];
            throw new CliError({
              reason: 'missing_value',
              message: `Give a condition: ${inputs.join(', ')}.`,
              data: { inputs },
              next: [nextCommand(['conditions', 'add', '--help'])],
            });
          }
          const before = new Set(
            (await repository.conditions.list([id])).map(
              (condition) => condition.id,
            ),
          );
          await repository.conditions.add(
            id,
            conditions,
            writtenBy(
              invocation,
              conditions.some((c) => c.kind === 'decision') ? 'ask' : 'wait',
            ),
          );
          const view = await itemView(repository, id);
          const added = view.conditions.filter(
            (condition) => !before.has(condition.id),
          );
          if (modes.json) {
            printJson({
              item: view.json,
              conditions: added,
              outcome: added.length > 0 ? 'added' : 'unchanged',
              next: [inspectItem(id)],
            });
          } else view.print();
        },
      }),
      backlogCommand({
        name: 'remove',
        summary: 'Remove a condition from its item',
        context: 'condition',
        consent: 'destructive',
        access: 'read-write',
        result: MUTATION_RESULT('condition', '"removed" | "planned"'),
        declare: (command) =>
          command
            .argument('<condition>', 'Condition ID', parseConditionId)
            .option('--dry-run', 'Show what it would remove; change nothing'),
        async run(invocation) {
          const { operands, options, repository, modes, confirm } = invocation;
          const [id] = operands;
          const condition = await repository.conditions.get(id);
          const words = recordedWords(condition);
          const effects = [
            `Removes condition #${id} (${conditionLabel(condition)}) of item #${condition.itemId}.`,
            ...(words === undefined
              ? []
              : [
                  `Its ${words} is kept only in the record of removed conditions.`,
                ]),
          ];
          if (options.dryRun) {
            planned(modes.json, { condition }, effects);
            return;
          }
          if (words !== undefined) {
            await confirm({
              tier: 'destructive',
              message: `Remove condition ${id} (${conditionLabel(condition)}) with its ${words}?`,
              effects,
            });
          }
          const removed = await repository.conditions.remove(
            id,
            writtenBy(invocation, 'remove-condition'),
          );
          if (modes.json) {
            printJson({
              condition: removed,
              outcome: 'removed',
              next: [inspectItem(removed.itemId)],
            });
            return;
          }
          (await itemView(repository, removed.itemId)).print();
        },
      }),
      backlogCommand({
        name: 'resolve',
        summary: 'Mark an until condition met, or answer a decision',
        context: 'condition',
        consent: 'ordinary',
        access: 'read-write',
        result: MUTATION_RESULT('condition', '"resolved" | "unchanged"'),
        declare: (command) =>
          command
            .argument('<condition>', 'Condition ID', parseConditionId)
            .option(
              '--message <TEXT>',
              'The note of an until condition, or the answer of a decision',
            ),
        async run(invocation) {
          const { operands, options, prompts, repository, modes } = invocation;
          const [id] = operands;
          const condition = await repository.conditions.get(id);
          const resolved = await resolveCondition(invocation, condition, () =>
            prompts.text(options.message, 'A message', ['--message', '<TEXT>']),
          );
          const view = await itemView(repository, condition.itemId);
          if (modes.json) {
            printJson({
              condition: view.conditions.find((each) => each.id === id),
              outcome: resolved ? 'resolved' : 'unchanged',
              next: [inspectItem(condition.itemId)],
            });
          } else view.print();
        },
      }),
    ],
  }),
  commandGroup({
    name: 'repos',
    summary: 'The registered repositories',
    commands: [
      backlogCommand({
        name: 'list',
        summary: 'List registered repositories',
        isDefault: true,
        context: 'none',
        consent: 'ordinary',
        access: 'read-write',
        result: LIST_RESULT('repositories'),
        declare: (command) => command,
        async run({ repository, modes }) {
          const repositories = await repository.listRepositories();
          if (modes.json) printJson(list('repositories', repositories));
          else printRepositories(repositories);
        },
      }),
      backlogCommand({
        name: 'relink',
        summary: 'Point a repository at the folder its checkout moved to',
        context: 'none',
        consent: 'destructive',
        access: 'read-write',
        result: MUTATION_RESULT(
          'repository',
          '"relinked" | "unchanged" | "planned"',
        ),
        declare: (command) =>
          command
            .argument('<repository>', 'The repository, by name or ID')
            .requiredOption('--path <DIR>', 'Its Git checkout now')
            .option('--dry-run', 'Show what it would change; change nothing'),
        async run(invocation) {
          const { operands, options, repository, modes, confirm } = invocation;
          const moving = await repository.getRepository(operands[0]);
          const target = resolveCheckout(options.path);
          if (
            moving.gitCommonDirectory === target.gitCommonDirectory &&
            moving.name === target.name
          ) {
            if (modes.json) {
              printJson({
                repository: moving,
                outcome: 'unchanged',
                next: [nextCommand(['repos', 'list'])],
              });
            } else printRelinkedRepository(moving);
            return;
          }
          const occupant = await repository.findRepositoryByGitCommonDirectory(
            target.gitCommonDirectory,
          );
          // A held occupant is refused by the move itself, before any effect.
          const deletes =
            occupant !== null &&
            occupant.id !== moving.id &&
            occupant.totalCount === 0
              ? occupant
              : undefined;
          const effects = [
            `Points repository "${moving.name}" (#${moving.id}) at ${target.gitCommonDirectory}.`,
            ...(deletes === undefined
              ? []
              : [
                  `Deletes the empty repository "${deletes.name}" (#${deletes.id}) registered at that folder.`,
                ]),
          ];
          if (options.dryRun) {
            planned(modes.json, { repository: moving }, effects);
            return;
          }
          if (deletes !== undefined) {
            await confirm({
              tier: 'destructive',
              message: `Relink "${moving.name}" and delete the empty repository "${deletes.name}"?`,
              effects,
            });
          }
          const relinked = await repository.moveRepository(operands[0], target);
          if (modes.json) {
            printJson({
              repository: relinked,
              ...(deletes === undefined ? {} : { deletedRepository: deletes }),
              outcome: 'relinked',
              next: [nextCommand(['repos', 'list'])],
            });
          } else printRelinkedRepository(relinked);
        },
      }),
    ],
  }),
  backlogCommand({
    name: 'ready',
    summary: 'List the items that are ready, and mark them seen',
    context: 'repository',
    consent: 'ordinary',
    access: 'read-write',
    result: LIST_RESULT('items'),
    declare: (command) => command,
    async run(invocation) {
      const { context } = invocation;
      if (context.kind === 'unregistered') {
        listUnregistered(invocation, context.checkout, 'items');
        return;
      }
      await listReady(invocation, scopeId(context));
    },
  }),
  backlogCommand({
    name: 'doctor',
    summary: 'Check the installation',
    context: 'none',
    consent: 'ordinary',
    access: 'read-only',
    result: '{ "checks": [...], "ok": boolean }; exit 1 when a check fails',
    declare: (command) => command,
    async run({ repository, modes }) {
      if (!(await runDoctor(repository, modes.json))) process.exitCode = 1;
    },
  }),
  backlogCommand({
    name: 'explore',
    summary: 'Explore the backlog in a terminal',
    context: 'none',
    consent: 'ordinary',
    access: 'read-write',
    result: 'none: a terminal only',
    declare: (command) =>
      itemSearch(
        itemFilters(
          command.option(
            '-r, --repository <REPOSITORY>',
            'A registered repository, by name or ID; else every one',
          ),
        ),
      ),
    async run(invocation) {
      const { options, prompts, repository } = invocation;
      prompts.requireTerminal(['items', 'list']);
      const repositoryId = options.repository
        ? (await repository.getRepository(options.repository)).id
        : undefined;
      await exploreBacklog(
        repository,
        matchingItems(invocation, searchOf(options), {
          ...filtersOf(options),
          repositoryId,
        }),
      );
    },
  }),
  standaloneCommand({
    name: 'serve',
    summary: 'Serve the database of this machine over HTTP',
    consent: 'ordinary',
    result: 'its URL on stdout, "Ready on <URL>" on stderr',
    declare: (command) =>
      command.option(
        '--port <PORT>',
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

function inspectItem(id: number): NextCommand {
  return nextCommand(['items', 'inspect', String(id)]);
}

/** A list result: no page follows, since every list is whole. */
function list<Noun extends string, Value>(noun: Noun, values: Value[]) {
  return { [noun]: values, pagination: { next: null } };
}

/**
 * A read in a Git checkout that is not registered: nothing to list, and
 * `items create` is the write that registers it.
 */
function listUnregistered(
  { modes }: Session,
  checkout: GitRepository,
  noun: 'items' | 'conditions',
) {
  if (!modes.json) {
    printUnregistered(checkout.name);
    return;
  }
  printJson({
    ...list(noun, []),
    next: [
      nextCommand([
        'items',
        'create',
        '--title',
        '<TEXT>',
        '--kind',
        '<KIND>',
        '--work-type',
        '<TYPE>',
      ]),
    ],
  });
}

/** The repository ID of a resolved scope; none for every repository. */
function scopeId(
  scope: Exclude<RepositoryScope, { kind: 'unregistered' }>,
): number | undefined {
  return scope.kind === 'all' ? undefined : scope.repository.id;
}

/** The result of a --dry-run: what it read, and the effects it would have. */
function planned(
  json: boolean,
  read: Record<string, unknown>,
  effects: readonly string[],
) {
  if (json) printJson({ ...read, outcome: 'planned', effects });
  else printPlanned(effects);
}

/** The stats of a repository that holds no item yet. */
function noStats(sinceMs: number): BacklogStats {
  const kinds = { feature: 0, defect: 0, risk: 0, debt: 0 };
  const workTypes = { business: 0, internal: 0, change: 0, unplanned: 0 };
  return {
    openByKind: kinds,
    openByWorkType: workTypes,
    doneSinceByKind: kinds,
    doneSinceByWorkType: workTypes,
    openTotal: 0,
    doneSinceTotal: 0,
    sinceMs,
  };
}

function inReadiness(
  wanted: readonly Readiness[] | undefined,
  readiness: Readiness,
): boolean {
  return wanted === undefined || wanted.includes(readiness);
}

/** Whether the update would change any field of the item. */
function changedFields(item: BacklogItem, input: UpdateBacklogItem): boolean {
  return (
    (input.repositoryId !== undefined &&
      input.repositoryId !== item.repositoryId) ||
    (input.title !== undefined && input.title !== item.title) ||
    (input.description !== undefined &&
      input.description !== item.description) ||
    (input.kind !== undefined && input.kind !== item.kind) ||
    (input.workType !== undefined && input.workType !== item.workType) ||
    (input.source !== undefined && input.source !== (item.source ?? ''))
  );
}

/** The words a person recorded on a condition: a met note or an answer. */
function recordedWords(condition: StoredCondition): string | undefined {
  if (condition.kind === 'until' && condition.met) {
    return `met note "${condition.met.note}"`;
  }
  if (condition.kind === 'decision' && condition.answer) {
    return `answer "${condition.answer.text}"`;
  }
  return undefined;
}

/**
 * Marks an until condition met with the message, or answers a decision with
 * it; true when it did, false when the same message was already recorded.
 * npm, Git and the blocking item resolve the other kinds.
 */
async function resolveCondition(
  invocation: Session,
  condition: StoredCondition,
  message: () => Promise<string>,
): Promise<boolean> {
  const { repository } = invocation;
  switch (condition.kind) {
    case 'blocked-by':
    case 'published':
    case 'clean':
      throw new CliError({
        reason: 'condition_checked_by_tool',
        message: `Condition #${condition.id} is a ${condition.kind} condition; ${condition.kind === 'blocked-by' ? 'its item is met when the blocking item is done' : 'its check decides when it is met'}. Remove it if it no longer applies.`,
        data: { condition: condition.id, kind: condition.kind },
        next: [nextCommand(['conditions', 'remove', String(condition.id)])],
      });
    case 'until': {
      const note = await message();
      try {
        await repository.conditions.markMet(
          condition.id,
          note,
          writtenBy(invocation, 'met'),
        );
        return true;
      } catch (error) {
        if (!(error instanceof ConditionAlreadyMetError)) throw error;
        const current = await repository.conditions.get(condition.id);
        if (current.kind === 'until' && current.met?.note === note)
          return false;
        throw error;
      }
    }
    case 'decision': {
      const answer = await message();
      if (condition.answer !== null) {
        if (condition.answer.text === answer) return false;
        throw new CliError({
          reason: 'condition_already_met',
          message: `Decision #${condition.id} is already answered.`,
          data: {},
        });
      }
      // The store answers the item's one open decision; an item never holds
      // two (OpenDecisionExistsError), so this unanswered one is it, unless
      // its item is done.
      const item = await repository.get(condition.itemId);
      const open = (
        await repository.conditions.openDecisions(item.repositoryId)
      ).find((decision) => decision.itemId === item.id);
      if (open?.conditionId !== condition.id) {
        throw new CliError({
          reason: 'no_open_decision',
          message: `Decision #${condition.id} is not the open decision of #${item.id}.`,
          data: {},
          next: [inspectItem(item.id)],
        });
      }
      await repository.conditions.answer(
        item.id,
        answer,
        writtenBy(invocation, 'decide'),
      );
      return true;
    }
  }
}

async function listReady(
  invocation: Session,
  repositoryId: number | undefined,
) {
  const { repository, modes } = invocation;
  const items = await repository.list({ repositoryId, status: 'open' });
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
  if (modes.json) printJson(list('items', entries));
  else printReady(entries);
}

interface FilterOptions {
  readonly kind?: BacklogKind;
  readonly workType?: WorkType;
  readonly status?: BacklogStatus;
}

interface SearchOptions {
  readonly query?: string;
  readonly similar?: string;
  readonly limit?: number;
  readonly item?: number[];
}

function filtersOf(options: FilterOptions): BacklogFilters {
  return {
    kind: options.kind,
    workType: options.workType,
    status: options.status,
  };
}

/**
 * What `items list` selects: the items a session wrote, the items of IDs,
 * the best matches of words or of a text's meaning, or the items of the
 * filters. Each takes one, so options of two fail before any work.
 */
type Selection =
  | { readonly kind: 'session'; readonly session: string }
  | { readonly kind: 'ids'; readonly ids: readonly number[] }
  | { readonly kind: 'keywords'; readonly words: string }
  | { readonly kind: 'similar'; readonly text: string; readonly limit: number }
  | { readonly kind: 'filters' };

type Search = Exclude<Selection, { kind: 'session' }>;

function selectionOf(
  options: SearchOptions & { readonly session?: string },
): Selection {
  if (options.session !== undefined) {
    if (!options.session.trim()) {
      throw invalidArguments('--session takes a session ID.', '--session');
    }
    if (options.query !== undefined || options.similar !== undefined) {
      throw invalidArguments(
        'Use either --session or a search, not both.',
        '--session',
        options.query === undefined ? '--similar' : '--query',
      );
    }
    if (options.item !== undefined) {
      throw invalidArguments(
        'Use either --session or --item, not both.',
        '--session',
        '--item',
      );
    }
    return { kind: 'session', session: options.session };
  }
  return searchOf(options);
}

function searchOf(options: SearchOptions): Search {
  const words = options.query?.trim();
  const similar = options.similar?.trim();
  if (words && similar) {
    throw invalidArguments(
      'Use either --query or --similar, not both.',
      '--query',
      '--similar',
    );
  }
  if (options.item !== undefined) {
    if (words || similar) {
      throw invalidArguments(
        'Use either --item or a search, not both.',
        '--item',
        words ? '--query' : '--similar',
      );
    }
    return { kind: 'ids', ids: options.item };
  }
  if (words) return { kind: 'keywords', words };
  if (similar) {
    return {
      kind: 'similar',
      text: similar,
      limit: options.limit ?? SIMILAR_LIMIT,
    };
  }
  return { kind: 'filters' };
}

/** The items that a session wrote, each with the session's writes to it. */
async function listSessionItems(
  { repository, modes }: Session,
  session: string,
  options: { readonly readiness?: Readiness[]; readonly limit?: number },
  filters: BacklogFilters,
) {
  const items = await repository.listWrittenBy(session, filters);
  const conditions = await evaluateConditions(
    repository,
    items.filter((item) => item.status === 'open').map((item) => item.id),
  );
  const events = await repository.eventsOf(
    session,
    items.map((item) => item.id),
  );
  const listed = items
    .map((item) => ({
      ...item,
      readiness: readinessOf(item, conditions.get(item.id) ?? []),
      sessionEvents: events[item.id] ?? [],
    }))
    .filter((item) => inReadiness(options.readiness, item.readiness))
    .slice(0, options.limit);
  if (modes.json) printJson(list('items', listed));
  else printSessionItems(listed);
}

/**
 * The items of a selection within the filters; a search gives them best
 * match first. Each call searches again, so it sees every write before it.
 */
function matchingItems(
  { repository, search }: Session,
  selection: Search,
  filters: BacklogFilters,
): () => Promise<BacklogItem[]> {
  switch (selection.kind) {
    case 'ids':
      return async () => await repository.listIds(selection.ids, filters);
    case 'keywords':
      return async () =>
        await repository.items(await search.keywords(selection.words, filters));
    case 'similar':
      return async () => {
        const found = await search.similar(
          selection.text,
          filters,
          selection.limit,
        );
        const { warning } = found;
        if (warning !== undefined) {
          process.stderr.write(
            `${warning.name} [${warning.code}]: ${warning.message}\n`,
          );
        }
        return await repository.items(found.ids);
      };
    case 'filters':
      return async () => await repository.list(filters);
  }
}

function resolveCheckout(folder: string): GitRepository {
  try {
    return resolveCurrentGitRepository(resolve(folder));
  } catch (error) {
    if (!(error instanceof GitRepositoryRequiredError)) throw error;
    throw invalidArguments(`"${folder}" is not a Git checkout.`, '--path');
  }
}

/** An item with its readiness and evaluated conditions, for a result or a note. */
async function itemView(repository: Backlog, id: number) {
  const item = await repository.get(id);
  const conditions = (await evaluateConditions(repository, [id])).get(id) ?? [];
  const readiness = readinessOf(item, conditions);
  return {
    conditions,
    json: { ...item, readiness, conditions },
    print: () => {
      printItemWithConditions(item, readiness, conditions);
    },
  };
}

async function setItemStatus(
  invocation: Session,
  id: number,
  status: BacklogStatus,
) {
  const { repository, modes } = invocation;
  const existing = await repository.get(id);
  const changed = existing.status !== status;
  const item = changed
    ? await repository.setStatus(
        id,
        status,
        writtenBy(invocation, status === 'done' ? 'done' : 'reopen'),
      )
    : existing;
  let outcome: 'unchanged' | 'completed' | 'reopened' = 'unchanged';
  if (changed) outcome = status === 'done' ? 'completed' : 'reopened';
  if (modes.json) {
    printJson({ item, outcome, next: [inspectItem(id)] });
  } else printItem(item);
}

function evaluateConditions(
  repository: Backlog,
  itemIds: readonly number[],
): Promise<Map<number, Condition[]>> {
  return new ConditionEvaluator(repository.conditions, {
    refresh: true,
  }).evaluate(itemIds);
}

interface ConditionOptions {
  readonly blockedBy: readonly number[];
  readonly published: readonly string[];
  readonly clean: readonly string[];
  readonly event: readonly string[];
  readonly question?: string;
}

/**
 * The conditions of --blocked-by, --published, --clean, --event and
 * --question: an item of --blocked-by and a repository of --clean must
 * exist.
 */
async function resolveConditions(
  options: ConditionOptions,
  repository: Backlog,
): Promise<ConditionInput[]> {
  const blockedBy = await Promise.all(
    options.blockedBy.map(async (blockingItemId): Promise<ConditionInput> => {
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
          `--clean takes repository:glob, for example deepagents:apps/docs/**; got "${value}".`,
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
  const events = options.event.map((value): ConditionInput => {
    if (!value.trim()) {
      throw invalidArguments('--event takes the text of an event.', '--event');
    }
    return { kind: 'until', text: value };
  });
  const question = options.question;
  if (question !== undefined && !question.trim()) {
    throw invalidArguments(
      '--question takes the text of a question.',
      '--question',
    );
  }
  const decisions: ConditionInput[] =
    question === undefined ? [] : [{ kind: 'decision', question }];
  return [...blockedBy, ...published, ...clean, ...events, ...decisions];
}
