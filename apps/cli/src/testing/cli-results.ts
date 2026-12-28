import z from 'zod';

/**
 * The documents that the CLI prints with --json, as its test files read them.
 * Each schema names the fields that a test passes on or maps over; every
 * other field stays in the parsed value, as `unknown`, so an assertion on a
 * whole document still sees all of it.
 */
const storedCondition = z.looseObject({
  id: z.number(),
  itemId: z.number(),
  createdAtMs: z.number(),
});

const check = z.looseObject({ state: z.string(), detail: z.string() });

const condition = z.discriminatedUnion('kind', [
  storedCondition.extend({
    kind: z.literal('blocked-by'),
    blockingItemId: z.number(),
  }),
  storedCondition.extend({
    kind: z.literal('published'),
    packageName: z.string(),
    range: z.string(),
    check: check.nullable(),
  }),
  storedCondition.extend({
    kind: z.literal('clean'),
    glob: z.string(),
    check: check.nullable(),
  }),
  storedCondition.extend({
    kind: z.literal('until'),
    text: z.string(),
    met: z.looseObject({ note: z.string() }).nullable(),
  }),
  storedCondition.extend({
    kind: z.literal('decision'),
    question: z.string(),
    answer: z.looseObject({ text: z.string() }).nullable(),
  }),
]);

export type PrintedCondition = z.infer<typeof condition>;

const item = z.looseObject({
  id: z.number(),
  repositoryId: z.number(),
  repositoryName: z.string(),
  title: z.string(),
  status: z.string(),
});

/** A command that gives one item. */
export const itemResult = z.looseObject({ item });

const inspectedItem = item.extend({
  readiness: z.string(),
  conditions: z.array(condition),
});

export type InspectedItem = z.infer<typeof inspectedItem>;

/** A command that gives one item with its conditions, as `items inspect`. */
export const inspectedItemResult = z.looseObject({ item: inspectedItem });

const listedItem = item.extend({ readiness: z.string() });

export type ListedItem = z.infer<typeof listedItem>;

/** A list of items: `items list` and `ready`. */
export const itemsResult = z.looseObject({ items: z.array(listedItem) });

/** `items list --session`: each item with the writes of the session. */
export const sessionItemsResult = z.looseObject({
  items: z.array(
    listedItem.extend({
      sessionEvents: z.array(
        z.looseObject({ action: z.string(), atMs: z.number() }),
      ),
    }),
  ),
});

/** `conditions list`, and the conditions that `conditions add` added. */
export const conditionsResult = z.looseObject({
  conditions: z.array(condition),
});

/** `conditions add`: the item with the conditions that it added. */
export const addedConditionsResult = conditionsResult.extend({
  item: inspectedItem,
});

/** A command that writes one condition, or plans to. */
export const conditionResult = z.looseObject({ condition });

const repository = z.looseObject({ id: z.number(), name: z.string() });

export const repositoriesResult = z.looseObject({
  repositories: z.array(repository),
});

/** `repos relink` onto the folder of an empty repository, which it deletes. */
export const relinkResult = z.looseObject({
  repository,
  deletedRepository: repository,
});

const doctorChecks = z.array(
  z.looseObject({
    label: z.string(),
    status: z.string(),
    detail: z.string(),
  }),
);

export const doctorResult = z.looseObject({
  ok: z.boolean(),
  checks: doctorChecks,
});

/** `doctor --on-copy`. */
export const onCopyResult = z.looseObject({
  outcome: z.string(),
  checks: doctorChecks,
});

/** `--help --json` of one command. */
export const commandHelpResult = z.looseObject({
  path: z.string(),
  options: z.array(z.looseObject({ flags: z.string() })),
});

/** `help --json`: every command. */
export const helpResult = z.looseObject({
  commands: z.array(commandHelpResult),
});

/** The commands that a result or an error gives to run next. */
export const nextResult = z.array(z.looseObject({ command: z.string() }));

/** The document that a failed command writes on stderr. */
export const errorResult = z.looseObject({
  reason: z.string(),
  next: nextResult,
});

/** JSON that is not the whole output of a command. */
export function parseJson(text: string): unknown {
  return JSON.parse(text);
}
