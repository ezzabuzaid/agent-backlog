import { ErrorCodec } from '@zukhruf/rpc';
import z from 'zod';

import {
  AmbiguousRepositoryError,
  BACKLOG_KINDS,
  BACKLOG_STATUSES,
  type Backlog,
  type BacklogConditions,
  BacklogItemNotFoundError,
  BlockedByCycleError,
  BlockingItemRemovalError,
  ConditionAlreadyMetError,
  ConditionNotFoundError,
  ITEM_ACTIONS,
  type ItemSearch,
  NoOpenDecisionError,
  OpenDecisionExistsError,
  RepositoryNotEmptyError,
  RepositoryNotFoundError,
  WORK_TYPES,
} from '@agent-backlog/backlog';

type ItemOperation = Exclude<keyof Backlog, 'conditions'>;
type ConditionOperation = keyof BacklogConditions;
type SearchOperation = keyof ItemSearch;

/**
 * The path of each operation under /backlog/: an item operation by its name,
 * a condition operation under conditions/ and a search under search/.
 */
export type OperationPath =
  | ItemOperation
  | `conditions/${ConditionOperation}`
  | `search/${SearchOperation}`;

const id = z.number().int();
const ids = z.array(id);
const kind = z.enum(BACKLOG_KINDS);
const workType = z.enum(WORK_TYPES);
const status = z.enum(BACKLOG_STATUSES);
const sessionWrite = z.object({
  session: z.string(),
  action: z.enum(ITEM_ACTIONS),
});
const by = sessionWrite.optional();
const gitRepository = z.object({
  name: z.string(),
  gitCommonDirectory: z.string(),
});
const repositorySummary = gitRepository.extend({
  id,
  createdAtMs: z.number(),
  lastSeenAtMs: z.number(),
  totalCount: z.number(),
  openCount: z.number(),
  doneCount: z.number(),
  openDefectCount: z.number(),
  lastItemUpdateMs: z.number().nullable(),
});
const backlogItem = z.object({
  id,
  repositoryId: id,
  repositoryName: z.string(),
  gitCommonDirectory: z.string(),
  title: z.string(),
  description: z.string(),
  kind,
  workType,
  status,
  source: z.string().nullable(),
  createdAtMs: z.number(),
  updatedAtMs: z.number(),
  completedAtMs: z.number().nullable(),
});
const backlogFilters = z.object({
  kind: kind.optional(),
  workType: workType.optional(),
  repositoryId: id.optional(),
  status: status.optional(),
});
const filters = backlogFilters.optional();
const conditionInput = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('blocked-by'), blockingItemId: id }),
  z.object({
    kind: z.literal('published'),
    packageName: z.string(),
    range: z.string(),
  }),
  z.object({ kind: z.literal('clean'), repositoryId: id, glob: z.string() }),
  z.object({ kind: z.literal('until'), text: z.string() }),
  z.object({ kind: z.literal('decision'), question: z.string() }),
]);
const conditionState = z.enum(['met', 'not-met', 'unknown']);
const conditionCheck = z.object({
  state: conditionState,
  detail: z.string(),
  checkedAtMs: z.number(),
});
const storedBase = { id, itemId: id, createdAtMs: z.number() };
const publishedCondition = z.object({
  ...storedBase,
  kind: z.literal('published'),
  packageName: z.string(),
  range: z.string(),
  check: conditionCheck.nullable(),
});
const cleanCondition = z.object({
  ...storedBase,
  kind: z.literal('clean'),
  repositoryId: id,
  repositoryName: z.string(),
  gitCommonDirectory: z.string(),
  glob: z.string(),
  check: conditionCheck.nullable(),
});
const checkedCondition = z.discriminatedUnion('kind', [
  publishedCondition,
  cleanCondition,
]);
const storedCondition = z.discriminatedUnion('kind', [
  z.object({
    ...storedBase,
    kind: z.literal('blocked-by'),
    blockingItemId: id,
    blockingItemDone: z.boolean(),
  }),
  publishedCondition,
  cleanCondition,
  z.object({
    ...storedBase,
    kind: z.literal('until'),
    text: z.string(),
    met: z.object({ note: z.string(), metAtMs: z.number() }).nullable(),
  }),
  z.object({
    ...storedBase,
    kind: z.literal('decision'),
    question: z.string(),
    answer: z.object({ text: z.string(), answeredAtMs: z.number() }).nullable(),
  }),
]);
const searchWarning = z.object({
  name: z.string(),
  code: z.string(),
  message: z.string(),
});
const countsByKind = z.record(kind, z.number());
const countsByWorkType = z.record(workType, z.number());

/**
 * What an operation does to the backlog: a `read` changes no row of it (a
 * search may catch its own index up, which a second run repeats harmlessly),
 * and a `write` changes rows, so a second run of a write that reached the
 * server could apply it twice.
 */
export type Effect = 'read' | 'write';

/**
 * The check of each operation's arguments, which the server runs before the
 * backlog does, and of its answer, which the client runs before the caller
 * gets it: the two ends run on two machines, each at its own commit, as
 * @zukhruf/rpc checks params and answers (mutex ADR 0017).
 */
export const OPERATIONS = {
  registerRepository: {
    effect: 'write',
    params: z.tuple([gitRepository]),
    answer: repositorySummary,
  },
  getRepository: {
    effect: 'read',
    params: z.tuple([z.string()]),
    answer: repositorySummary,
  },
  findRepositoryByGitCommonDirectory: {
    effect: 'read',
    params: z.tuple([z.string()]),
    answer: repositorySummary.nullable(),
  },
  listRepositories: {
    effect: 'read',
    params: z.tuple([]),
    answer: z.array(repositorySummary),
  },
  moveRepository: {
    effect: 'write',
    params: z.tuple([z.string(), gitRepository]),
    answer: repositorySummary,
  },
  create: {
    effect: 'write',
    params: z.tuple([
      gitRepository,
      z.object({
        title: z.string(),
        description: z.string().optional(),
        kind,
        workType,
        source: z.string().optional(),
      }),
      z.array(conditionInput).optional(),
      by,
    ]),
    answer: backlogItem,
  },
  update: {
    effect: 'write',
    params: z.tuple([
      id,
      z.object({
        repositoryId: id.optional(),
        title: z.string().optional(),
        description: z.string().optional(),
        kind: kind.optional(),
        workType: workType.optional(),
        source: z.string().optional(),
      }),
      by,
    ]),
    answer: backlogItem,
  },
  setStatus: {
    effect: 'write',
    params: z.tuple([id, status, by]),
    answer: backlogItem,
  },
  remove: { effect: 'write', params: z.tuple([id, by]), answer: backlogItem },
  get: { effect: 'read', params: z.tuple([id]), answer: backlogItem },
  list: {
    effect: 'read',
    params: z.tuple([filters]),
    answer: z.array(backlogItem),
  },
  listIds: {
    effect: 'read',
    params: z.tuple([ids, filters]),
    answer: z.array(backlogItem),
  },
  listWrittenBy: {
    effect: 'read',
    params: z.tuple([z.string(), filters]),
    answer: z.array(backlogItem),
  },
  items: {
    effect: 'read',
    params: z.tuple([ids]),
    answer: z.array(backlogItem),
  },
  eventsOf: {
    effect: 'read',
    params: z.tuple([z.string(), ids]),
    answer: z.partialRecord(
      z.coerce.number().pipe(id),
      z.array(z.object({ action: z.enum(ITEM_ACTIONS), atMs: z.number() })),
    ),
  },
  stats: {
    effect: 'read',
    params: z.tuple([id.optional(), z.number()]),
    answer: z.object({
      openByKind: countsByKind,
      openByWorkType: countsByWorkType,
      doneSinceByKind: countsByKind,
      doneSinceByWorkType: countsByWorkType,
      openTotal: z.number(),
      doneSinceTotal: z.number(),
      sinceMs: z.number(),
    }),
  },
  diagnose: {
    effect: 'read',
    params: z.tuple([]),
    answer: z.object({
      databasePath: z.string(),
      foreignKeyViolationCount: z.number(),
      integrityMessages: z.array(z.string()),
      schemaVersion: z.number(),
      sqliteVersion: z.string(),
    }),
  },
  'conditions/add': {
    effect: 'write',
    params: z.tuple([id, z.array(conditionInput), by]),
    answer: z.undefined(),
  },
  'conditions/list': {
    effect: 'read',
    params: z.tuple([ids.optional()]),
    answer: z.array(storedCondition),
  },
  'conditions/get': {
    effect: 'read',
    params: z.tuple([id]),
    answer: storedCondition,
  },
  'conditions/remove': {
    effect: 'write',
    params: z.tuple([id, by]),
    answer: z.intersection(
      storedCondition,
      z.object({ removedAtMs: z.number() }),
    ),
  },
  'conditions/saveCheck': {
    effect: 'write',
    params: z.tuple([
      checkedCondition,
      z.object({ state: conditionState, detail: z.string() }),
    ]),
    answer: conditionCheck,
  },
  'conditions/markMet': {
    effect: 'write',
    params: z.tuple([id, z.string(), by]),
    answer: id,
  },
  'conditions/answer': {
    effect: 'write',
    params: z.tuple([id, z.string(), by]),
    answer: z.undefined(),
  },
  'conditions/openDecisions': {
    effect: 'read',
    params: z.tuple([id.optional()]),
    answer: z.array(
      z.object({
        conditionId: id,
        itemId: id,
        itemTitle: z.string(),
        repositoryName: z.string(),
        question: z.string(),
        createdAtMs: z.number(),
      }),
    ),
  },
  'conditions/markReady': {
    effect: 'write',
    params: z.tuple([ids, ids]),
    answer: ids,
  },
  'conditions/listTriggerProseWithoutConditions': {
    effect: 'read',
    params: z.tuple([]),
    answer: ids,
  },
  'conditions/nowMs': {
    effect: 'read',
    params: z.tuple([]),
    answer: z.number(),
  },
  'search/keywords': {
    effect: 'read',
    params: z.tuple([z.string(), backlogFilters]),
    answer: ids,
  },
  'search/similar': {
    effect: 'read',
    params: z.tuple([z.string(), backlogFilters, z.number().int()]),
    answer: z.discriminatedUnion('found', [
      z
        .object({
          found: z.literal('by meaning and words'),
          ids,
          warning: searchWarning.optional(),
        })
        // JSON drops an undefined warning, so the key is absent on the wire;
        // the answer names it again, as SimilarItems has it.
        .transform(({ warning, ...answer }) => ({ ...answer, warning })),
      z.object({ found: z.literal('by words'), ids, warning: searchWarning }),
    ]),
  },
} as const satisfies Record<
  OperationPath,
  { effect: Effect; params: z.ZodTuple; answer: z.ZodType }
>;

export type Operations = typeof OPERATIONS;

export function isOperationPath(path: string): path is OperationPath {
  return Object.hasOwn(OPERATIONS, path);
}

/** The refusals of the backlog, which reach the client as the same class. */
export const backlogErrors = new ErrorCodec([
  AmbiguousRepositoryError,
  BacklogItemNotFoundError,
  BlockedByCycleError,
  BlockingItemRemovalError,
  ConditionAlreadyMetError,
  ConditionNotFoundError,
  NoOpenDecisionError,
  OpenDecisionExistsError,
  RepositoryNotEmptyError,
  RepositoryNotFoundError,
]);
