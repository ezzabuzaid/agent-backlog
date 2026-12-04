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

export class BlockingItemRemovalError extends Error {
  constructor(id: number) {
    super(
      `#${id} is a blocked-by condition of another item; mark it done instead of removing it.`,
    );
    this.name = 'BlockingItemRemovalError';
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

export class ConditionNotFoundError extends Error {
  constructor(kind: string, id: number) {
    super(`No ${kind} condition #${id} was found.`);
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
  constructor(itemId: number, question: string) {
    super(
      `#${itemId} already waits on the question "${question}". Record its answer with decide first.`,
    );
    this.name = 'OpenDecisionExistsError';
  }
}

export class NoOpenDecisionError extends Error {
  constructor(itemId: number) {
    super(`#${itemId} has no decision that waits for an answer.`);
    this.name = 'NoOpenDecisionError';
  }
}
