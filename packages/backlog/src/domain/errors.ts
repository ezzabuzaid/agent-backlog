/**
 * The refusals of the backlog's operations. They are part of the contract of
 * `Backlog`, so every implementation throws them and a remote client rebuilds
 * them as the same class.
 */
export class BacklogItemNotFoundError extends Error {
  constructor(id: number) {
    super(`Backlog item #${id} was not found.`);
    this.name = 'BacklogItemNotFoundError';
  }
}

export class RepositoryNotFoundError extends Error {
  constructor(selector: string) {
    super(`Repository "${selector}" was not found.`);
    this.name = 'RepositoryNotFoundError';
  }
}

export class AmbiguousRepositoryError extends Error {
  constructor(selector: string) {
    super(
      `Repository "${selector}" is ambiguous. Use its numeric repository ID.`,
    );
    this.name = 'AmbiguousRepositoryError';
  }
}

/**
 * A repository that a move would delete to take over its folder still holds
 * items, or clean conditions name it; either has to go first.
 */
export class RepositoryNotEmptyError extends Error {
  readonly repository: {
    readonly id: number;
    readonly name: string;
    readonly gitCommonDirectory: string;
  };
  readonly itemCount: number;
  readonly cleanConditionCount: number;

  constructor(
    repository: RepositoryNotEmptyError['repository'],
    itemCount: number,
    cleanConditionCount: number,
  ) {
    const where = `repository "${repository.name}" (#${repository.id}) at ${repository.gitCommonDirectory}`;
    super(
      itemCount > 0
        ? `The folder is already ${where}, which holds ${itemCount} item${itemCount === 1 ? '' : 's'}; move or delete them first.`
        : `The folder is already ${where}, which ${cleanConditionCount} clean condition${cleanConditionCount === 1 ? '' : 's'} name${cleanConditionCount === 1 ? 's' : ''}; remove them first.`,
    );
    this.name = 'RepositoryNotEmptyError';
    this.repository = {
      id: repository.id,
      name: repository.name,
      gitCommonDirectory: repository.gitCommonDirectory,
    };
    this.itemCount = itemCount;
    this.cleanConditionCount = cleanConditionCount;
  }
}

/** A blocked-by condition that waits on the item a removal would delete. */
export interface BlockingCondition {
  readonly id: number;
  readonly itemId: number;
}

export class BlockingItemRemovalError extends Error {
  readonly conditions: readonly BlockingCondition[];

  constructor(id: number, conditions: readonly BlockingCondition[]) {
    const waiting = conditions
      .map((condition) => `#${condition.itemId} (condition ${condition.id})`)
      .join(', ');
    super(
      `#${id} is a blocked-by condition of ${waiting}; complete it with agent-backlog items complete ${id} instead of deleting it.`,
    );
    this.name = 'BlockingItemRemovalError';
    this.conditions = conditions;
  }
}

export class BlockedByCycleError extends Error {
  constructor(itemId: number, blockingItemId: number) {
    super(
      `#${itemId} cannot be blocked by #${blockingItemId}: #${blockingItemId} already waits on #${itemId}.`,
    );
    this.name = 'BlockedByCycleError';
  }
}

export class CompletedIntoItselfError extends Error {
  constructor(id: number) {
    super(`#${id} cannot be completed into itself.`);
    this.name = 'CompletedIntoItselfError';
  }
}

export class CompletedIntoCycleError extends Error {
  /** The ids along the links, from the other item back to the item. */
  readonly chain: readonly [number, ...number[], number];

  /** `between` holds the ids that the links pass on the way back. */
  constructor(itemId: number, intoItemId: number, between: readonly number[]) {
    const way = between.map((id) => `#${id}, #${id} into `).join('');
    super(
      `#${itemId} cannot be completed into #${intoItemId}: #${intoItemId} was completed into ${way}#${itemId}.`,
    );
    this.name = 'CompletedIntoCycleError';
    this.chain = [intoItemId, ...between, itemId];
  }
}

/** Other items were completed into the item that a removal would delete. */
export class CompletedIntoItemRemovalError extends Error {
  readonly completedItemIds: readonly number[];

  constructor(id: number, completedItemIds: readonly number[]) {
    const completed = completedItemIds.map((itemId) => `#${itemId}`).join(', ');
    super(
      `#${id} cannot be deleted: ${completed} ${completedItemIds.length === 1 ? 'was' : 'were'} completed into it.`,
    );
    this.name = 'CompletedIntoItemRemovalError';
    this.completedItemIds = completedItemIds;
  }
}

/** No condition has the id, or none of the kind when the lookup names one. */
export class ConditionNotFoundError extends Error {
  constructor(id: number, kind?: string) {
    super(
      `No ${kind === undefined ? '' : `${kind} `}condition #${id} was found.`,
    );
    this.name = 'ConditionNotFoundError';
  }
}

export class ConditionAlreadyMetError extends Error {
  constructor(id: number) {
    super(`Until condition #${id} is already met.`);
    this.name = 'ConditionAlreadyMetError';
  }
}

export class OpenDecisionExistsError extends Error {
  readonly condition: number;

  constructor(itemId: number, question: string, condition: number) {
    super(
      `#${itemId} already waits on the question "${question}" (condition ${condition}). Answer it first with agent-backlog conditions resolve ${condition} --message <TEXT>.`,
    );
    this.name = 'OpenDecisionExistsError';
    this.condition = condition;
  }
}

export class NoOpenDecisionError extends Error {
  constructor(itemId: number) {
    super(`#${itemId} has no decision that waits for an answer.`);
    this.name = 'NoOpenDecisionError';
  }
}
