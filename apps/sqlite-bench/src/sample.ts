import { defaultRng } from '@zukhruf/random';
import { open } from '@zukhruf/sqlite-open';

import {
  type BacklogKind,
  type GitRepository,
  type WorkType,
  isBacklogKind,
  isWorkType,
} from '@agent-backlog/backlog';
import { readNumber } from '@agent-backlog/backlog-store';

import { COMMANDS, type Command, type CommandCall } from './commands.ts';

/** The calls of one capture, and the database clock they run at. */
export interface CapturePlan {
  /** The frozen time of SQLite's unixepoch, in ms: the snapshot's last check. */
  readonly nowMs: number;
  readonly calls: readonly CommandCall[];
}

interface ItemRow {
  readonly id: number;
  readonly title: string;
  readonly description: string;
  readonly kind: BacklogKind;
  readonly workType: WorkType;
  readonly status: string;
  readonly repository: GitRepository;
  /** Every stored npm and Git check of the item is current at nowMs. */
  readonly current: boolean;
}

/** Words of a title that a keyword search can find: four letters or more. */
const WORD = /[\p{L}\p{N}]{4,}/gu;

/**
 * The calls of a capture: `calls` of each command, with ids, repositories and
 * texts drawn by a seeded generator from the snapshot's own rows, so the same
 * seed and file give the same calls.
 *
 * The CLI evaluates conditions with `refresh`, which runs `npm view` and `git
 * status` for each check older than its window. The capture freezes the
 * database clock at the snapshot's last check and draws only items and
 * repositories whose checks are current then, so no check runs.
 */
export function planCapture(
  backlogFile: string,
  options: { readonly calls: number; readonly seed: number },
): CapturePlan {
  using database = open(backlogFile, { readOnly: true });
  const clock = database
    .prepare(
      `SELECT max(checked_at_ms) AS now_ms FROM (
         SELECT checked_at_ms FROM published_checks
         UNION ALL SELECT checked_at_ms FROM clean_checks
       )`,
    )
    .get();
  if (clock === undefined || clock.now_ms === null) {
    throw new Error('The snapshot holds no npm or Git check to set the clock.');
  }
  const nowMs = readNumber(clock, 'now_ms');
  // The windows of packages/readiness/src/condition-evaluator.ts isStale:
  // 10 minutes for a published check that is not met, 1 minute for a clean
  // one. Mirror a change of either window here.
  const items = database
    .prepare(
      `SELECT b.id, b.title, b.description, b.kind, b.work_type, b.status,
         r.name, r.git_common_directory,
         NOT EXISTS (
           SELECT 1 FROM published_conditions AS c
           LEFT JOIN published_checks AS k ON k.condition_id = c.id
           WHERE c.item_id = b.id AND (
             k.condition_id IS NULL
             OR (k.state <> 'met' AND :now - k.checked_at_ms >= 600000)
           )
         ) AND NOT EXISTS (
           SELECT 1 FROM clean_conditions AS c
           LEFT JOIN clean_checks AS k ON k.condition_id = c.id
           WHERE c.item_id = b.id AND (
             k.condition_id IS NULL OR :now - k.checked_at_ms >= 60000
           )
         ) AS current
       FROM backlog_items AS b
       JOIN repositories AS r ON r.id = b.repository_id
       ORDER BY b.id`,
    )
    .all({ now: nowMs })
    .map((row): ItemRow => ({
      id: readNumber(row, 'id'),
      title: String(row.title),
      description: String(row.description),
      kind: checked(String(row.kind), isBacklogKind),
      workType: checked(String(row.work_type), isWorkType),
      status: String(row.status),
      repository: {
        name: String(row.name),
        gitCommonDirectory: String(row.git_common_directory),
      },
      current: readNumber(row, 'current') === 1,
    }));

  // A repository whose open items are all current: list, ready and a search
  // evaluate the conditions of its open items.
  const stale = new Set(
    items
      .filter((item) => item.status === 'open' && !item.current)
      .map((item) => item.repository.gitCommonDirectory),
  );
  const repositories = [
    ...new Map(
      items
        .filter(
          (item) =>
            item.status === 'open' &&
            !stale.has(item.repository.gitCommonDirectory),
        )
        .map((item) => [item.repository.gitCommonDirectory, item.repository]),
    ).values(),
  ];
  const inScope = items.filter(
    (item) => !stale.has(item.repository.gitCommonDirectory),
  );
  const searchable = inScope.filter(
    (item) => (item.title.match(WORD)?.length ?? 0) >= 2,
  );
  const openItems = items.filter((item) => item.status === 'open');
  if (repositories.length === 0 || searchable.length === 0) {
    throw new Error('No repository of the snapshot has current checks only.');
  }
  if (openItems.length < 2 * options.calls) {
    throw new Error(
      `update and done take ${2 * options.calls} open items; the snapshot has ${openItems.length}.`,
    );
  }

  const rng = defaultRng(options.seed);
  const n = options.calls;
  const written = rng.choice(openItems, 2 * n, { replace: false });
  const descriptions = rng.choice(items, n).map((item) => item.description);
  const calls: Record<Command, CommandCall[]> = {
    show: rng
      .choice(
        items.filter((item) => item.current),
        n,
      )
      .map(({ id }) => ({ command: 'show', id })),
    list: rng
      .choice(repositories, n)
      .map((repository) => ({ command: 'list', repository })),
    'list --search': rng.choice(searchable, n).map((item) => {
      const words = item.title.match(WORD) ?? [];
      const [at = 0] = rng.integers(0, words.length - 1, 1);
      return {
        command: 'list --search',
        repository: item.repository,
        words: words.slice(at, at + 2).join(' '),
      };
    }),
    ready: rng
      .choice(repositories, n)
      .map((repository) => ({ command: 'ready', repository })),
    decisions: rng
      .choice(repositories, n)
      .map((repository) => ({ command: 'decisions', repository })),
    add: rng.choice(inScope, n).map((item) => ({
      command: 'add',
      repository: item.repository,
      title: item.title,
      kind: item.kind,
      workType: item.workType,
      description: item.description,
    })),
    update: written.slice(0, n).map((item, index) => ({
      command: 'update',
      id: item.id,
      description: descriptions[index] ?? item.description,
    })),
    done: written.slice(n).map(({ id }) => ({ command: 'done', id })),
  };
  return { nowMs, calls: COMMANDS.flatMap((command) => calls[command]) };
}

function checked<T extends string>(
  value: string,
  is: (value: string) => value is T,
): T {
  if (!is(value)) throw new Error(`Unexpected value in the snapshot: ${value}`);
  return value;
}
