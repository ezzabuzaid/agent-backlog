import * as clack from '@clack/prompts';
import { formatDistanceToNowStrict } from 'date-fns';

import { STATS_WINDOW_DAYS } from '@agent-backlog/backlog';
import type {
  Backlog,
  BacklogItem,
  BacklogStats,
  CompletedInto,
  CompletedIntoKind,
  Condition,
  ConditionCheck,
  ConditionState,
  DoctorCheck,
  DoctorReport,
  ItemWithReadiness,
  Readiness,
  ReadyEntry,
  RepositorySummary,
  SessionItem,
  StoredCondition,
} from '@agent-backlog/backlog';

// The human output of each command. The --json result of each is built by
// the command and written by printJson.

const BAR_CELL_COUNT = 10;
const BAR_FILLED_CELL = '█';
const BAR_EMPTY_CELL = '░';
const PERCENT_WIDTH = 4;

/** A condition as `conditions list` gives it: with its item's title and repository. */
export type ListedCondition = Condition & {
  itemTitle: string;
  itemRepositoryName: string;
};

export interface ItemBox {
  readonly text: string;
  readonly title: string;
}

/** The box of an item; `replaced` is the link that the command replaced. */
export async function itemBox(
  item: BacklogItem,
  backlog: Backlog,
  replaced?: CompletedInto,
): Promise<ItemBox> {
  return {
    text: await formatItem(item, backlog, replaced),
    title: `#${item.id} · ${item.kind} · ${item.workType}`,
  };
}

export function printItemBox({ text, title }: ItemBox): void {
  clack.note(text, title);
}

export async function printItem(
  item: BacklogItem,
  backlog: Backlog,
): Promise<void> {
  printItemBox(await itemBox(item, backlog));
}

export async function printItemWithConditions(
  item: BacklogItem,
  readiness: Readiness,
  conditions: Condition[],
  backlog: Backlog,
): Promise<void> {
  const lines = [await formatItem(item, backlog)];
  if (conditions.length > 0) {
    lines.push('', 'Conditions', ...conditions.map(formatCondition));
  }
  clack.note(
    lines.join('\n'),
    `#${item.id} · ${item.kind} · ${item.workType} · ${readiness}`,
  );
}

export function printReady(entries: ReadyEntry[]): void {
  const ready = entries.filter((entry) => entry.readiness === 'ready');
  const unknown = entries.filter((entry) => entry.readiness === 'unknown');
  if (ready.length === 0 && unknown.length === 0) {
    clack.log.info('No item is ready.');
    return;
  }

  if (ready.length > 0) {
    clack.log.step(`Ready (${ready.length})`);
    for (const entry of ready) {
      clack.log.message(
        `#${entry.id}  ${entry.title}${entry.newlyReady ? '  · new' : ''}\n    ${entry.repositoryName} · ${entry.kind} · ${entry.workType} · ${formatAge(entry.updatedAtMs)}`,
      );
    }
  }

  if (unknown.length > 0) {
    clack.log.step(`Unknown (${unknown.length})`);
    for (const entry of unknown) {
      clack.log.message(
        [
          `#${entry.id}  ${entry.title}`,
          ...entry.unknownConditions.map(formatCondition),
        ].join('\n'),
      );
    }
  }
}

export function printConditions(conditions: ListedCondition[]): void {
  if (conditions.length === 0) {
    clack.log.info('No condition matches.');
    return;
  }

  for (const condition of conditions) {
    clack.log.message(
      `${formatCondition(condition).trim()}\n    #${condition.itemId}  ${condition.itemTitle} · ${condition.itemRepositoryName} · added ${formatAge(condition.createdAtMs)}`,
    );
  }
}

export function printItems(items: ItemWithReadiness[]): void {
  if (items.length === 0) {
    clack.log.info('No backlog items found.');
    return;
  }

  for (const item of items) {
    clack.log.message(
      `#${item.id}  ${item.title}\n    ${item.repositoryName} · ${item.kind} · ${item.workType} · ${item.readiness} · ${formatAge(item.updatedAtMs)}`,
    );
  }
}

export function printSessionItems(items: SessionItem[]): void {
  if (items.length === 0) {
    clack.log.info('The session wrote no backlog item.');
    return;
  }

  for (const item of items) {
    clack.log.message(
      `#${item.id}  ${item.title}\n    ${item.repositoryName} · ${item.kind} · ${item.workType} · ${item.readiness} · ${item.sessionEvents.map((event) => event.action).join(', ')}`,
    );
  }
}

/** A read in a Git checkout that no write registered yet. */
export function printUnregistered(name: string): void {
  clack.log.info(`No items in ${name}; agent-backlog items create files one.`);
}

export function printStats(stats: BacklogStats): void {
  clack.note(formatStats(stats), 'Work distribution');
}

export function printRepositories(repositories: RepositorySummary[]): void {
  if (repositories.length === 0) {
    clack.log.info('No repositories have registered a backlog yet.');
    return;
  }

  for (const repository of repositories) {
    clack.log.message(
      `${repository.name}\n    #${repository.id} · ${repository.openCount} open · ${repository.doneCount} done`,
    );
  }
}

export function printRelinkedRepository(repository: RepositorySummary): void {
  clack.log.success(
    `${repository.name} (#${repository.id}) now lives at ${repository.gitCommonDirectory}`,
  );
}

/** The effects a --dry-run would have, none of them done. */
export function printPlanned(effects: readonly string[]): void {
  clack.log.info(['Planned, nothing changed:', ...effects].join('\n'));
}

export function printDoctorReport(report: DoctorReport, json: boolean): void {
  if (json) {
    printJson(report);
    return;
  }
  printChecks(report.checks);
}

export function printChecks(checks: readonly DoctorCheck[]): void {
  for (const check of checks) {
    const message = `${check.label}: ${check.detail}`;
    if (check.status === 'pass') clack.log.success(message);
    if (check.status === 'warn') clack.log.warn(message);
    if (check.status === 'fail') clack.log.error(message);
  }
}

/**
 * An item as --json gives it: `completedInto` is null for an item with no
 * link, where the backlog leaves it out.
 */
export function itemJson<Item extends BacklogItem>(item: Item) {
  return { ...item, completedInto: item.completedInto ?? null };
}

export function printJson(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function formatStats(stats: BacklogStats): string {
  const lines = [
    'Open by work type',
    formatDistribution(stats.openByWorkType, stats.openTotal),
    '',
    'Open by kind',
    formatDistribution(stats.openByKind, stats.openTotal),
    '',
    `Completed last ${STATS_WINDOW_DAYS} days`,
  ];

  if (stats.doneSinceTotal === 0) {
    lines.push('  No items completed in this window.');
  } else {
    const unplannedCount = stats.doneSinceByWorkType.unplanned;
    const unplannedShare = Math.round(
      (unplannedCount / stats.doneSinceTotal) * 100,
    );
    lines.push(
      `  Unplanned share: ${unplannedShare}% (${unplannedCount} of ${stats.doneSinceTotal})`,
      formatDistribution(stats.doneSinceByWorkType, stats.doneSinceTotal),
    );
  }

  return lines.join('\n');
}

function formatDistribution(
  counts: Record<string, number>,
  total: number,
): string {
  const entries = Object.entries(counts).sort(
    ([, first], [, second]) => second - first,
  );
  const labelWidth = Math.max(...entries.map(([label]) => label.length));
  const countWidth = Math.max(
    ...entries.map(([, count]) => String(count).length),
  );

  return entries
    .map(([label, count]) => {
      const share = total === 0 ? 0 : count / total;
      const filled = Math.round(share * BAR_CELL_COUNT);
      const bar =
        BAR_FILLED_CELL.repeat(filled) +
        BAR_EMPTY_CELL.repeat(BAR_CELL_COUNT - filled);
      const percent = `${Math.round(share * 100)}%`.padStart(PERCENT_WIDTH);
      return `  ${label.padEnd(labelWidth)}  ${String(count).padStart(countWidth)}  ${bar} ${percent}`;
    })
    .join('\n');
}

async function formatItem(
  item: BacklogItem,
  backlog: Backlog,
  replaced?: CompletedInto,
) {
  const lines = [
    item.title,
    '',
    `${item.repositoryName} · ${item.kind} · ${item.workType} · ${item.status}`,
  ];
  if (item.completedInto) {
    lines.push(await formatCompletedInto(item.completedInto, backlog));
  }
  if (replaced) lines.push(`Replaced: ${formatLink(replaced)}`);
  lines.push(`Updated ${formatAge(item.updatedAtMs)}`);

  if (item.description) lines.push('', item.description);
  if (item.source !== null && item.source !== '')
    lines.push('', `Source: ${item.source}`);

  return lines.join('\n');
}

const COMPLETED_INTO_LABELS: Record<CompletedIntoKind, string> = {
  duplicate: 'Duplicate of',
  merged: 'Merged into',
};

function formatLink({ kind, itemId, itemTitle }: CompletedInto): string {
  return `${COMPLETED_INTO_LABELS[kind]} #${itemId} ${itemTitle}`;
}

/** The link has the title of the other item; its status takes a read. */
async function formatCompletedInto(into: CompletedInto, backlog: Backlog) {
  const link = formatLink(into);
  try {
    const { status } = await backlog.get(into.itemId);
    return `${link} · ${status}`;
  } catch {
    // Any failure: the write that this box reports is done, so a failed read
    // of another item's status must not make its command fail.
    return link;
  }
}

const STATE_LABELS: Record<ConditionState, string> = {
  met: 'met',
  'not-met': 'not met',
  unknown: 'unknown',
};

function formatCondition(condition: Condition): string {
  return `  [${STATE_LABELS[condition.state]}] ${describeCondition(condition)}`;
}

/** What a condition waits on, in words: `until "the release ships"`. */
export function conditionLabel(condition: StoredCondition): string {
  switch (condition.kind) {
    case 'blocked-by':
      return `blocked by item #${condition.blockingItemId}`;
    case 'published':
      return `published ${condition.packageName}@${condition.range}`;
    case 'clean':
      return `clean ${condition.repositoryName}:${condition.glob}`;
    case 'until':
      return `until "${condition.text}"`;
    case 'decision':
      return `decision "${condition.question}"`;
  }
}

/** A condition with its ID and what it holds: `#7 until "…" · met 2 days ago: …`. */
function describeCondition(condition: StoredCondition): string {
  const label = `#${condition.id} ${conditionLabel(condition)}`;
  switch (condition.kind) {
    case 'blocked-by':
      return label;
    case 'published':
    case 'clean':
      return `${label}${formatCheck(condition.check)}`;
    case 'until':
      return `${label}${condition.met ? ` · met ${formatAge(condition.met.metAtMs)}: ${condition.met.note}` : ''}`;
    case 'decision':
      return `${label}${condition.answer ? ` · answered ${formatAge(condition.answer.answeredAtMs)}: ${condition.answer.text}` : ''}`;
  }
}

function formatCheck(check: ConditionCheck | null): string {
  return check
    ? ` · checked ${formatAge(check.checkedAtMs)}: ${check.detail}`
    : ' · not checked yet';
}

function formatAge(value: number): string {
  return formatDistanceToNowStrict(new Date(value), { addSuffix: true });
}
