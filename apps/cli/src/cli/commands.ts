import { resolve } from 'node:path';

import type { Command, OptionValues } from '@commander-js/extra-typings';
import { subDays } from 'date-fns';

import type {
  Backlog,
  BacklogFilters,
  BacklogItem,
  BacklogStats,
  BacklogViews,
  CheckedCondition,
  CompletedIntoInput,
  CompletedIntoKind,
  EvaluatedItem,
  GitRepository,
  ItemAction,
  ItemSearch,
  ItemSnapshot,
  NamedConditionInput,
  RanCheck,
  Readiness,
  ReadyAnswer,
  SessionWrite,
  StoredCondition,
  UpdateBacklogItem,
  ViewScope,
} from '@agent-backlog/backlog';
import {
  CompletedIntoItselfError,
  ConditionAlreadyMetError,
  STATS_WINDOW_DAYS,
} from '@agent-backlog/backlog';
import {
  GitRepositoryRequiredError,
  resolveCurrentGitRepository,
} from '@agent-backlog/git-repository';
import { runChecks } from '@agent-backlog/readiness';

import {
  type CommandNode,
  type Renamed,
  backlogCommand,
  commandGroup,
  framed,
  openBacklog,
  standaloneCommand,
} from './command-layer.ts';
import { reportOnCopy, tryOnCopy } from './doctor-on-copy.ts';
import { doctorChecks, reportChecks } from './doctor.ts';
import { itemEndedIn } from './ended-in-note.ts';
import {
  CliError,
  type NextCommand,
  invalidArguments,
  nextCommand,
} from './errors.ts';
import { exploreBacklog } from './explorer.ts';
import {
  ListedItems,
  SIMILAR_LIMIT,
  type SearchSelection,
  SearchedItems,
} from './item-selection.ts';
import {
  type ListedCondition,
  conditionLabel,
  itemBox,
  itemJson,
  printConditions,
  printItem,
  printItemBox,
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
  nonBlank,
  otherItemId,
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

/** What a handler reads of its run: the backlog, the --json mode, the session. */
interface Session {
  readonly repository: Backlog;
  readonly search: ItemSearch;
  readonly views: BacklogViews;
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
  command: Command<Args, Opts>,
) {
  return command
    .option('--kind <KIND>', 'Item kind', parseKind)
    .option('--work-type <TYPE>', 'How the work entered', parseWorkType)
    .option('--status <STATUS>', 'open | done', parseStatus);
}

function itemSearch<Args extends unknown[], Opts extends OptionValues>(
  command: Command<Args, Opts>,
) {
  return command
    .option('-q, --query <TEXT>', 'Items containing every word')
    .option(
      '--similar <TEXT>',
      'Items most like the text, by meaning and words',
    );
}

function conditionOptions<Args extends unknown[], Opts extends OptionValues>(
  command: Command<Args, Opts>,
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
          const { options, context, modes, views } = invocation;
          const snapshot = await views.snapshot(
            new ListedItems(options).query(context),
          );
          if (snapshot.scope === 'unregistered') {
            listUnregistered(invocation, snapshot.checkout, 'items');
            return;
          }
          if (snapshot.select === 'session') {
            const listed = (
              await checked(views, snapshot.items, snapshot.staleChecks)
            )
              .map(withoutConditions)
              .filter((item) => inReadiness(options.readiness, item.readiness))
              .slice(0, options.limit);
            if (modes.json) printJson(list('items', listed.map(itemJson)));
            else printSessionItems(listed);
            return;
          }
          if (snapshot.select === 'similar' && snapshot.warning !== undefined) {
            const { warning } = snapshot;
            process.stderr.write(
              `${warning.name} [${warning.code}]: ${warning.message}\n`,
            );
          }
          const listed = (
            await checked(views, snapshot.items, snapshot.staleChecks)
          )
            .map(withoutConditions)
            .filter((item) => inReadiness(options.readiness, item.readiness))
            .slice(
              0,
              snapshot.select === 'similar' ? undefined : options.limit,
            );
          if (modes.json) printJson(list('items', listed.map(itemJson)));
          else printItems(listed);
        },
      }),
      backlogCommand({
        name: 'inspect',
        summary: 'Show an item with its conditions',
        context: 'item',
        consent: 'ordinary',
        result: `{ "item": ${ITEM} }`,
        declare: (command) =>
          command.argument('<item>', 'Item ID', parseItemId),
        async run(invocation) {
          const item = await itemView(invocation.views, invocation.operands[0]);
          if (invocation.modes.json) printJson({ item: itemJson(item) });
          else await printEvaluatedItem(item, invocation.repository);
        },
      }),
      backlogCommand({
        name: 'create',
        summary: 'Create an item',
        context: 'setup',
        consent: 'ordinary',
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
          const { options, prompts, repository, views, context } = invocation;
          prompts.requireInputs([
            [['--title', '<TEXT>'], nonBlank(options.title)],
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
          const view = await checkedView(
            views,
            await views.create(
              context,
              item,
              namedConditions(options),
              writtenBy(invocation, 'add'),
            ),
          );
          if (invocation.modes.json) {
            printJson({
              item: itemJson(view),
              outcome: 'created',
              next: [inspectItem(view.id)],
            });
          } else await printEvaluatedItem(view, repository);
        },
      }),
      backlogCommand({
        name: 'update',
        summary: 'Update the fields of an item',
        context: 'item',
        consent: 'ordinary',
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
            repositoryId: await optionalRepositoryId(
              repository,
              options.repository,
            ),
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
              item: itemJson(item),
              outcome: changes ? 'updated' : 'unchanged',
              next: [inspectItem(id)],
            });
          } else await printItem(item, repository);
        },
      }),
      backlogCommand({
        name: 'complete',
        summary: 'Mark an item done',
        context: 'item',
        consent: 'ordinary',
        result: MUTATION_RESULT('item', '"completed" | "unchanged"'),
        declare: (command) =>
          command
            .argument('<item>', 'Item ID', parseItemId)
            .option(
              '--duplicate-of <ITEM>',
              'It was filed for the same problem or change as this item',
              otherItemId('--duplicate-of'),
            )
            .option(
              '--merged-into <ITEM>',
              'It was a different request, and this item took over its work',
              otherItemId('--merged-into'),
            ),
        async run(invocation) {
          const { operands, options, repository, modes } = invocation;
          const [id] = operands;
          const into = namedInto(options);
          const existing = await repository.get(id);
          const completes =
            existing.status === 'open' ||
            (into !== undefined && !isLinkedTo(existing, into));
          const item = completes
            ? await completeItem(invocation, id, into)
            : existing;
          const replaced = completes ? existing.completedInto : undefined;
          const noted =
            completes && into === undefined ? itemEndedIn(item) : undefined;
          const links = noted === undefined ? [] : linkCommands(id, noted);
          if (modes.json) {
            printJson({
              item: {
                ...itemJson(item),
                ...(into === undefined
                  ? {}
                  : { replacedLink: replaced ?? null }),
              },
              outcome: completes ? 'completed' : 'unchanged',
              next: [...links, inspectItem(id)],
            });
            return;
          }
          printItemBox(await itemBox(item, repository, replaced));
          if (noted !== undefined) {
            const next = links.map(({ command }) => `Next: ${command}\n`);
            process.stderr.write(
              `The description of #${id} names #${noted} as the item it ended in, but no link records it.\n${next.join('')}`,
            );
          }
        },
      }),
      backlogCommand({
        name: 'reopen',
        summary: 'Reopen a done item',
        context: 'item',
        consent: 'ordinary',
        result: MUTATION_RESULT('item', '"reopened" | "unchanged"'),
        declare: (command) =>
          command.argument('<item>', 'Item ID', parseItemId),
        async run(invocation) {
          const { operands, repository, modes, session } = invocation;
          const [id] = operands;
          const existing = await repository.get(id);
          const reopens = existing.status === 'done';
          const item = reopens
            ? await repository.reopen(id, session)
            : existing;
          if (modes.json) {
            printJson({
              item: itemJson(item),
              outcome: reopens ? 'reopened' : 'unchanged',
              next: [inspectItem(id)],
            });
          } else await printItem(item, repository);
        },
      }),
      backlogCommand({
        name: 'delete',
        summary: 'Delete an item and its conditions',
        context: 'item',
        consent: 'severe',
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
            planned(modes.json, { item: itemJson(existing) }, effects);
            return;
          }
          await confirm({
            tier: 'severe',
            message: `Delete item ${id} "${existing.title}"? This cannot be undone.`,
            effects,
            target: String(id),
          });
          const remove = async () =>
            await repository.remove(id, writtenBy(invocation, 'remove'));
          if (modes.json) {
            printJson({
              item: itemJson(await remove()),
              outcome: 'deleted',
              next: [nextCommand(['items', 'list'])],
            });
            return;
          }
          const box = await itemBox(existing, repository);
          await remove();
          printItemBox(box);
        },
      }),
      backlogCommand({
        name: 'stats',
        summary: 'Show how the work is distributed',
        context: 'repository',
        consent: 'ordinary',
        result: '{ "stats": {...} }',
        declare: (command) => command,
        async run({ context, repository, modes }) {
          const sinceMs = subDays(new Date(), STATS_WINDOW_DAYS).getTime();
          const scope = await resolveScope(repository, context);
          const stats =
            scope.kind === 'unregistered'
              ? noStats(sinceMs)
              : await repository.stats(scope.repositoryId, sinceMs);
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
          const { options, context, views, modes } = invocation;
          const snapshot = await views.snapshot({
            scope: context,
            select:
              options.item === undefined
                ? { kind: 'filters' }
                : { kind: 'ids', ids: options.item },
            filters: options.item === undefined ? { status: 'open' } : {},
          });
          if (snapshot.scope === 'unregistered') {
            listUnregistered(invocation, snapshot.checkout, 'conditions');
            return;
          }
          const { kind, state } = options;
          // Only published and clean conditions are checked by npm or Git.
          const refresh =
            kind === undefined || kind === 'published' || kind === 'clean';
          const items = await checked(
            views,
            snapshot.items,
            refresh ? snapshot.staleChecks : [],
          );
          const listed = items
            .flatMap((item) =>
              item.conditions.map((condition): ListedCondition => ({
                ...condition,
                itemTitle: item.title,
                itemRepositoryName: item.repositoryName,
              })),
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
        result:
          '{ "item": Item, "conditions": [added], "outcome": "added" | "unchanged", "next": [...] }',
        declare: (command) =>
          conditionOptions(command.argument('<item>', 'Item ID', parseItemId)),
        async run(invocation) {
          const { operands, options, repository, views, modes } = invocation;
          const [id] = operands;
          const conditions = namedConditions(options);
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
          const answer = await views.addConditions(
            id,
            conditions,
            writtenBy(
              invocation,
              conditions.some((c) => c.kind === 'decision') ? 'ask' : 'wait',
            ),
          );
          const view = await checkedView(views, answer);
          const added = view.conditions.filter((condition) =>
            answer.added.includes(condition.id),
          );
          if (modes.json) {
            printJson({
              item: itemJson(view),
              conditions: added,
              outcome: added.length > 0 ? 'added' : 'unchanged',
              next: [inspectItem(id)],
            });
          } else await printEvaluatedItem(view, repository);
        },
      }),
      backlogCommand({
        name: 'remove',
        summary: 'Remove a condition from its item',
        context: 'condition',
        consent: 'destructive',
        result: MUTATION_RESULT('condition', '"removed" | "planned"'),
        declare: (command) =>
          command
            .argument('<condition>', 'Condition ID', parseConditionId)
            .option('--dry-run', 'Show what it would remove; change nothing'),
        async run(invocation) {
          const { operands, options, repository, views, modes, confirm } =
            invocation;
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
          await printEvaluatedItem(
            await itemView(views, removed.itemId),
            repository,
          );
        },
      }),
      backlogCommand({
        name: 'resolve',
        summary: 'Mark an until condition met, or answer a decision',
        context: 'condition',
        consent: 'ordinary',
        result: MUTATION_RESULT('condition', '"resolved" | "unchanged"'),
        declare: (command) =>
          command
            .argument('<condition>', 'Condition ID', parseConditionId)
            .option(
              '--message <TEXT>',
              'The note of an until condition, or the answer of a decision',
            ),
        async run(invocation) {
          const { operands, options, prompts, repository, views, modes } =
            invocation;
          const [id] = operands;
          const condition = await repository.conditions.get(id);
          const resolved = await resolveCondition(invocation, condition, () =>
            prompts.text(options.message, 'A message', ['--message', '<TEXT>']),
          );
          const view = await itemView(views, condition.itemId);
          if (modes.json) {
            printJson({
              condition: view.conditions.find((each) => each.id === id),
              outcome: resolved ? 'resolved' : 'unchanged',
              next: [inspectItem(condition.itemId)],
            });
          } else await printEvaluatedItem(view, repository);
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
    result: LIST_RESULT('items'),
    declare: (command) => command,
    async run(invocation) {
      const { context, views, modes } = invocation;
      const answer = await ready(views, context);
      if (answer.kind === 'unregistered') {
        listUnregistered(invocation, answer.checkout, 'items');
        return;
      }
      if (modes.json) printJson(list('items', answer.items.map(itemJson)));
      else printReady(answer.items);
    },
  }),
  standaloneCommand({
    name: 'doctor',
    summary: 'Check the installation',
    consent: 'ordinary',
    result:
      '{ "checks": [...], "ok": boolean }; exit 1 when a check fails. With --on-copy: { "outcome": "usable" | "unusable" | "no-verdict", "checks": [...] }; exit 0, 1 or 75',
    declare: (command) =>
      command.option(
        '--on-copy',
        'Try this version on a temporary copy of the local data files, with one new item and both searches; sends nothing',
      ),
    async run({ options, modes }) {
      if (options.onCopy === true) {
        reportOnCopy(await tryOnCopy(), modes.json);
        return;
      }
      using backlog = openBacklog('read-only');
      await framed(modes, async () =>
        reportChecks(await doctorChecks(backlog.repository), modes.json),
      );
    },
  }),
  backlogCommand({
    name: 'explore',
    summary: 'Explore the backlog in a terminal',
    context: 'none',
    consent: 'ordinary',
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
      const repositoryId = await optionalRepositoryId(
        repository,
        options.repository,
      );
      const searched = new SearchedItems(options);
      await exploreBacklog(
        repository,
        matchingItems(invocation, searched.select(), {
          ...searched.filters(),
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

/** The repository that `--repository` names; none without it or with "". */
async function optionalRepositoryId(
  repository: Backlog,
  selector: string | undefined,
): Promise<number | undefined> {
  if (selector === undefined || selector === '') return undefined;
  return (await repository.getRepository(selector)).id;
}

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
function list<Value>(noun: string, values: Value[]) {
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

/**
 * The repository of a scope, by its ID, as `items stats` reads it: none for
 * every repository, and a checkout that is not registered stays so.
 */
async function resolveScope(
  repository: Backlog,
  scope: ViewScope,
): Promise<
  | { kind: 'unregistered' }
  | { kind: 'resolved'; repositoryId: number | undefined }
> {
  switch (scope.kind) {
    case 'all':
      return { kind: 'resolved', repositoryId: undefined };
    case 'repository':
      return {
        kind: 'resolved',
        repositoryId: (await repository.getRepository(scope.selector)).id,
      };
    case 'checkout': {
      const registered = await repository.findRepositoryByGitCommonDirectory(
        scope.checkout.gitCommonDirectory,
      );
      return registered === null
        ? { kind: 'unregistered' }
        : { kind: 'resolved', repositoryId: registered.id };
    }
  }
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

// A check saved by the second call can only be stale again when a condition
// came between the calls; past this many calls the rest are unknown.
const READY_CALLS = 2;

/**
 * The entries of `ready` for the scope: when the backlog answers that checks
 * are stale, it runs them here and calls again with their results. The
 * checks still stale after `READY_CALLS` calls are saved as unknown, so
 * the calls end.
 */
async function ready(
  views: BacklogViews,
  scope: ViewScope,
): Promise<Exclude<ReadyAnswer, { kind: 'checks-needed' }>> {
  let answer = await views.ready(scope);
  for (let call = 1; answer.kind === 'checks-needed'; call++) {
    answer = await views.ready(
      scope,
      call < READY_CALLS
        ? await runChecks(answer.staleChecks)
        : notChecked(answer.staleChecks),
    );
  }
  return answer;
}

/** Each check as unknown: `ready` gave up running it. */
function notChecked(conditions: readonly CheckedCondition[]): RanCheck[] {
  return conditions.map((condition) => ({
    condition,
    result: {
      state: 'unknown',
      detail: 'Not checked: it became stale while ready ran its checks.',
    },
  }));
}

/**
 * The items of a selection within the filters; a search gives them best
 * match first. Each call searches again, so it sees every write before it.
 */
function matchingItems(
  { repository, search }: Session,
  selection: SearchSelection,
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

/**
 * The item with its readiness and conditions, after the checks of its
 * conditions that were stale ran here.
 */
async function itemView(
  views: BacklogViews,
  id: number,
): Promise<EvaluatedItem> {
  return await checkedView(views, await views.item(id));
}

/** The item of a snapshot, after the stale checks of its conditions ran here. */
async function checkedView(
  views: BacklogViews,
  { item, staleChecks }: ItemSnapshot,
): Promise<EvaluatedItem> {
  const [checkedItem = item] = await checked(views, [item], staleChecks);
  return checkedItem;
}

async function printEvaluatedItem(item: EvaluatedItem, repository: Backlog) {
  await printItemWithConditions(
    item,
    item.readiness,
    item.conditions,
    repository,
  );
}

/**
 * The items, after the stale checks of their conditions ran here: each item
 * of a saved check as the save answers it, with one call for every check.
 */
async function checked<Item extends EvaluatedItem>(
  views: BacklogViews,
  items: readonly Item[],
  staleChecks: readonly CheckedCondition[],
): Promise<Item[]> {
  if (staleChecks.length === 0) return [...items];
  const saved = new Map(
    (await views.saveChecks(await runChecks(staleChecks))).map((item) => [
      item.id,
      item,
    ]),
  );
  return items.map((item) => ({ ...item, ...saved.get(item.id) }));
}

/** An item as a list shows it: its readiness without its conditions. */
function withoutConditions<Item extends EvaluatedItem>({
  conditions: _conditions,
  ...item
}: Item): Omit<Item, 'conditions'> {
  return item;
}

const INTO_OPTIONS = {
  duplicate: '--duplicate-of',
  merged: '--merged-into',
} as const satisfies Record<CompletedIntoKind, string>;

/** The item of --duplicate-of or --merged-into; none without either. */
function namedInto({
  duplicateOf,
  mergedInto,
}: {
  readonly duplicateOf?: number;
  readonly mergedInto?: number;
}): CompletedIntoInput | undefined {
  if (duplicateOf !== undefined && mergedInto !== undefined) {
    throw new CliError({
      reason: 'invalid_arguments',
      message: 'Give --duplicate-of or --merged-into, not both.',
      data: { fields: Object.values(INTO_OPTIONS) },
      next: [nextCommand(['items', 'complete', '--help'])],
    });
  }
  if (duplicateOf !== undefined) {
    return { kind: 'duplicate', itemId: duplicateOf };
  }
  if (mergedInto !== undefined) return { kind: 'merged', itemId: mergedInto };
  return undefined;
}

function isLinkedTo(
  { completedInto }: BacklogItem,
  into: CompletedIntoInput,
): boolean {
  return (
    completedInto?.kind === into.kind && completedInto.itemId === into.itemId
  );
}

async function completeItem(
  { repository, session }: Session,
  id: number,
  into: CompletedIntoInput | undefined,
): Promise<BacklogItem> {
  try {
    return await repository.complete(id, into, session);
  } catch (error) {
    if (into === undefined || !(error instanceof CompletedIntoItselfError)) {
      throw error;
    }
    throw new CliError({
      reason: 'invalid_arguments',
      message: error.message,
      data: { fields: [INTO_OPTIONS[into.kind]] },
      next: [inspectItem(id)],
      cause: error,
    });
  }
}

/** The commands that link item `id` to `other`, one for each kind of link. */
function linkCommands(id: number, other: number): NextCommand[] {
  const complete = ['items', 'complete', String(id)];
  return [
    nextCommand(
      [...complete, INTO_OPTIONS.duplicate, String(other)],
      `#${id} was filed for the same problem or change as #${other}`,
    ),
    nextCommand(
      [...complete, INTO_OPTIONS.merged, String(other)],
      `#${id} was a different request, and #${other} took over its work`,
    ),
  ];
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
 * --question: the backlog refuses a repository of --clean or an item of
 * --blocked-by that does not exist.
 */
function namedConditions(options: ConditionOptions): NamedConditionInput[] {
  const blockedBy = options.blockedBy.map(
    (blockingItemId): NamedConditionInput => ({
      kind: 'blocked-by',
      blockingItemId,
    }),
  );
  const published = options.published.map((value): NamedConditionInput => {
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
  const clean = options.clean.map((value): NamedConditionInput => {
    const separator = value.indexOf(':');
    if (separator <= 0 || separator === value.length - 1) {
      throw invalidArguments(
        `--clean takes repository:glob, for example deepagents:apps/docs/**; got "${value}".`,
        '--clean',
      );
    }
    return {
      kind: 'clean',
      repository: value.slice(0, separator),
      glob: value.slice(separator + 1),
    };
  });
  const events = options.event.map((value): NamedConditionInput => {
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
  const decisions: NamedConditionInput[] =
    question === undefined ? [] : [{ kind: 'decision', question }];
  return [...blockedBy, ...published, ...clean, ...events, ...decisions];
}
