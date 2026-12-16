import type {
  BacklogConditions,
  CheckedCondition,
  Condition,
  StoredCondition,
} from '@agent-backlog/backlog';

import { runChecks } from './condition-checks.ts';

// A version on npm stays published, so a met published check is final. A
// release can land any minute after a not-met answer, and a network call per
// condition on each `ready` is the cost that the paper asks to avoid.
const PUBLISHED_RECHECK_MS = 10 * 60_000;
// Another session can commit or touch files at any moment, and git status is
// local and fast, so a clean check is kept only long enough for the commands
// of one burst of work.
const CLEAN_RECHECK_MS = 60_000;

/**
 * Gives each condition its state. With `refresh`, it runs again each npm and
 * Git check that is older than its window and stores the result; without it,
 * it reads the last stored result, and a condition never checked is unknown.
 */
export class ConditionEvaluator {
  readonly #conditions: BacklogConditions;
  readonly #refresh: boolean;

  constructor(conditions: BacklogConditions, options: { refresh: boolean }) {
    this.#conditions = conditions;
    this.#refresh = options.refresh;
  }

  /** The conditions of the given items, or of every open item, by item id. */
  async evaluate(
    itemIds?: readonly number[],
  ): Promise<Map<number, Condition[]>> {
    const nowMs = await this.#conditions.nowMs();
    const stored = await this.#conditions.list(itemIds);
    const ran = this.#refresh
      ? await runChecks(
          stored.flatMap((condition) =>
            (condition.kind === 'published' || condition.kind === 'clean') &&
            isStale(condition, nowMs)
              ? [condition]
              : [],
          ),
        )
      : [];
    const results = new Map(ran.map((check) => [check.condition.id, check]));
    const evaluated = await Promise.all(
      stored.map(async (condition): Promise<Condition> => {
        const fresh = results.get(condition.id);
        if (fresh === undefined) return storedState(condition);
        const check = await this.#conditions.saveCheck(
          fresh.condition,
          fresh.result,
        );
        return { ...fresh.condition, check, state: check.state };
      }),
    );

    return Map.groupBy(evaluated, (condition) => condition.itemId);
  }
}

/**
 * The state of a condition as the backlog stores it: a published or clean
 * condition has the state of its last check, and is unknown when never
 * checked.
 */
export function storedState(condition: StoredCondition): Condition {
  switch (condition.kind) {
    case 'blocked-by':
      return {
        ...condition,
        state: condition.blockingItemDone ? 'met' : 'not-met',
      };
    case 'until':
      return { ...condition, state: condition.met ? 'met' : 'not-met' };
    case 'decision':
      return { ...condition, state: condition.answer ? 'met' : 'not-met' };
    case 'published':
    case 'clean':
      return { ...condition, state: condition.check?.state ?? 'unknown' };
  }
}

/**
 * Whether the stored check of a condition is older than its window, at
 * `nowMs` of the database clock, or was never run.
 */
export function isStale(condition: CheckedCondition, nowMs: number): boolean {
  if (condition.check === null) return true;
  if (condition.kind === 'published' && condition.check.state === 'met') {
    return false;
  }
  const window =
    condition.kind === 'published' ? PUBLISHED_RECHECK_MS : CLEAN_RECHECK_MS;
  return nowMs - condition.check.checkedAtMs >= window;
}
