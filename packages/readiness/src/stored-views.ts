import {
  type BacklogFilters,
  type BacklogItem,
  type BacklogViews,
  type CheckedCondition,
  type Condition,
  type ConditionInput,
  type ConditionsAdded,
  type CreateBacklogItem,
  type EvaluatedItem,
  type GitRepository,
  type ItemQuery,
  type ItemSearch,
  type ItemSnapshot,
  type ItemsSnapshot,
  type NamedConditionInput,
  type RanCheck,
  type ReadyAnswer,
  type ReadyEntry,
  type SessionWrite,
  type ViewScope,
  readinessOf,
} from '@agent-backlog/backlog';
import type { BacklogRepository } from '@agent-backlog/backlog-store';

import { isStale, storedState } from './condition-evaluator.ts';

/** A scope as the store holds it: every repository is no repository ID. */
type ResolvedScope =
  | { kind: 'unregistered'; checkout: GitRepository }
  | { kind: 'resolved'; repositoryId: number | undefined };

/** The conditions of some items by item ID, as of one read. */
interface Evaluated {
  byItem: Map<number, Condition[]>;
  staleChecks: CheckedCondition[];
}

/**
 * The views of a SQLite store, with the searches of its index: each reads
 * the items and their conditions in one transaction of the store and gives
 * each condition the state of its stored check (as `ConditionEvaluator`
 * without `refresh`), so the CLI on this machine and `serveBacklog` for
 * another one answer with the same code.
 */
export class StoredViews implements BacklogViews {
  readonly #store: BacklogRepository;
  readonly #search: ItemSearch;

  constructor(store: BacklogRepository, search: ItemSearch) {
    this.#store = store;
    this.#search = search;
  }

  item(id: number): ItemSnapshot {
    return this.#store.read<ItemSnapshot>(() =>
      this.#itemSnapshot(this.#store.get(id)),
    );
  }

  create(
    repository: GitRepository,
    input: CreateBacklogItem,
    conditions: readonly NamedConditionInput[],
    by?: SessionWrite,
  ): ItemSnapshot {
    return this.#store.write<ItemSnapshot>(() =>
      this.#itemSnapshot(
        this.#store.create(
          repository,
          input,
          this.#resolveConditions(conditions),
          by,
        ),
      ),
    );
  }

  /**
   * The item is read first, so an item that does not exist is refused as
   * `item` refuses it, before a condition row names it.
   */
  addConditions(
    itemId: number,
    conditions: readonly NamedConditionInput[],
    by?: SessionWrite,
  ): ConditionsAdded {
    return this.#store.write<ConditionsAdded>(() => {
      const item = this.#store.get(itemId);
      const before = new Set(
        this.#store.conditions.list([itemId]).map((condition) => condition.id),
      );
      this.#store.conditions.add(
        itemId,
        this.#resolveConditions(conditions),
        by,
      );
      const snapshot = this.#itemSnapshot(item);
      return {
        ...snapshot,
        added: snapshot.item.conditions
          .map((condition) => condition.id)
          .filter((id) => !before.has(id)),
      };
    });
  }

  /**
   * A search runs before the read of its items, as the index answers it
   * apart from the database; each call searches again.
   */
  async snapshot(query: ItemQuery): Promise<ItemsSnapshot> {
    const { select } = query;
    if (select.kind !== 'keywords' && select.kind !== 'similar') {
      return this.#store.read<ItemsSnapshot>(() => {
        const scope = this.#resolve(query.scope);
        if (scope.kind === 'unregistered') return unregistered(scope);
        const filters = { ...query.filters, repositoryId: scope.repositoryId };
        switch (select.kind) {
          case 'filters':
            return {
              scope: 'resolved',
              select: 'filters',
              ...this.#evaluateItems(this.#store.list(filters)),
            };
          case 'ids':
            return {
              scope: 'resolved',
              select: 'ids',
              ...this.#evaluateItems(this.#store.listIds(select.ids, filters)),
            };
          case 'session':
            return this.#sessionItems(select.session, filters);
        }
      });
    }
    const scope = this.#store.read<ResolvedScope>(() =>
      this.#resolve(query.scope),
    );
    if (scope.kind === 'unregistered') return unregistered(scope);
    const filters = { ...query.filters, repositoryId: scope.repositoryId };
    if (select.kind === 'keywords') {
      const ids = await this.#search.keywords(select.words, filters);
      return this.#store.read<ItemsSnapshot>(() => ({
        scope: 'resolved',
        select: 'keywords',
        ...this.#evaluateItems(this.#store.items(ids)),
      }));
    }
    const found = await this.#search.similar(
      select.text,
      filters,
      select.limit,
    );
    return this.#store.read<ItemsSnapshot>(() => ({
      scope: 'resolved',
      select: 'similar',
      ...this.#evaluateItems(this.#store.items(found.ids)),
      warning: found.warning,
    }));
  }

  saveChecks(checks: readonly RanCheck[]): EvaluatedItem[] {
    return this.#store.write<EvaluatedItem[]>(() => {
      this.#save(checks);
      const ids = [...new Set(checks.map(({ condition }) => condition.itemId))];
      return this.#evaluateItems(
        this.#store.items(ids.toSorted((a, b) => a - b)),
      ).items;
    });
  }

  ready(scope: ViewScope, checks: readonly RanCheck[] = []): ReadyAnswer {
    return this.#store.write<ReadyAnswer>(() => {
      const resolved = this.#resolve(scope);
      if (resolved.kind === 'unregistered') return resolved;
      this.#save(checks);
      const items = this.#store.list({
        repositoryId: resolved.repositoryId,
        status: 'open',
      });
      const { byItem, staleChecks } = this.#evaluate(items);
      if (staleChecks.length > 0) return { kind: 'checks-needed', staleChecks };
      const entries = items.map((item) => {
        const conditions = byItem.get(item.id) ?? [];
        return { item, conditions, readiness: readinessOf(item, conditions) };
      });
      const newlyReady = this.#store.conditions.markReady(
        items.map((item) => item.id),
        entries
          .filter((entry) => entry.readiness === 'ready')
          .map((entry) => entry.item.id),
      );
      return {
        kind: 'marked',
        items: entries.flatMap(
          ({ item, conditions, readiness }): ReadyEntry[] => {
            if (readiness === 'ready') {
              return [
                {
                  ...item,
                  readiness,
                  newlyReady: newlyReady.includes(item.id),
                },
              ];
            }
            if (readiness === 'unknown') {
              return [
                {
                  ...item,
                  readiness,
                  unknownConditions: conditions.filter(
                    (condition) => condition.state === 'unknown',
                  ),
                },
              ];
            }
            return [];
          },
        ),
      };
    });
  }

  #itemSnapshot(item: BacklogItem): ItemSnapshot {
    const { byItem, staleChecks } = this.#evaluate([item]);
    return { item: evaluated(item, byItem), staleChecks };
  }

  /** Each clean condition with the ID of the repository it names. */
  #resolveConditions(
    conditions: readonly NamedConditionInput[],
  ): ConditionInput[] {
    return conditions.map((condition): ConditionInput =>
      condition.kind === 'clean'
        ? {
            kind: 'clean',
            repositoryId: this.#store.getRepository(condition.repository).id,
            glob: condition.glob,
          }
        : condition,
    );
  }

  #save(checks: readonly RanCheck[]): void {
    for (const { condition, result } of checks) {
      this.#store.conditions.saveCheck(condition, result);
    }
  }

  /** The scope's repository; a checkout that is not registered stays so. */
  #resolve(scope: ViewScope): ResolvedScope {
    switch (scope.kind) {
      case 'all':
        return { kind: 'resolved', repositoryId: undefined };
      case 'repository':
        return {
          kind: 'resolved',
          repositoryId: this.#store.getRepository(scope.selector).id,
        };
      case 'checkout': {
        const registered = this.#store.findRepositoryByGitCommonDirectory(
          scope.checkout.gitCommonDirectory,
        );
        return registered === null
          ? { kind: 'unregistered', checkout: scope.checkout }
          : { kind: 'resolved', repositoryId: registered.id };
      }
    }
  }

  /** The items, each with its conditions, and the stale checks of the open ones. */
  #evaluateItems(items: readonly BacklogItem[]): {
    items: EvaluatedItem[];
    staleChecks: CheckedCondition[];
  } {
    const { byItem, staleChecks } = this.#evaluate(items);
    return { items: items.map((item) => evaluated(item, byItem)), staleChecks };
  }

  #sessionItems(session: string, filters: BacklogFilters): ItemsSnapshot {
    const items = this.#store.listWrittenBy(session, filters);
    const events = this.#store.eventsOf(
      session,
      items.map((item) => item.id),
    );
    const { items: evaluatedItems, staleChecks } = this.#evaluateItems(items);
    return {
      scope: 'resolved',
      select: 'session',
      items: evaluatedItems.map((item) => ({
        ...item,
        sessionEvents: events[item.id] ?? [],
      })),
      staleChecks,
    };
  }

  /**
   * The conditions of the items in the state of their stored checks, and the
   * checks of the open ones that are stale on the database clock. It reads
   * in the transaction of its caller.
   */
  #evaluate(items: readonly BacklogItem[]): Evaluated {
    const nowMs = this.#store.conditions.nowMs();
    const open = new Set(
      items.filter((item) => item.status === 'open').map((item) => item.id),
    );
    const stored = this.#store.conditions.list(items.map((item) => item.id));
    return {
      byItem: Map.groupBy(
        stored.map(storedState),
        (condition) => condition.itemId,
      ),
      staleChecks: stored.flatMap((condition) =>
        (condition.kind === 'published' || condition.kind === 'clean') &&
        open.has(condition.itemId) &&
        isStale(condition, nowMs)
          ? [condition]
          : [],
      ),
    };
  }
}

function evaluated(
  item: BacklogItem,
  byItem: Map<number, Condition[]>,
): EvaluatedItem {
  const conditions = byItem.get(item.id) ?? [];
  return { ...item, readiness: readinessOf(item, conditions), conditions };
}

function unregistered(scope: {
  checkout: GitRepository;
}): Extract<ItemsSnapshot, { scope: 'unregistered' }> {
  return { scope: 'unregistered', checkout: scope.checkout };
}
