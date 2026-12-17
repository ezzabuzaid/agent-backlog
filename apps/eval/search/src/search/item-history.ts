import type { FileSystem } from '@zukhruf/fs';
import { z } from 'zod';

const row = z.object({
  _id: z.string(),
  created_at_ms: z.number(),
  events: z
    .array(z.object({ session: z.string(), at_ms: z.number() }))
    .refine(
      (events) =>
        events.every(
          (event, index) =>
            index === 0 || (events[index - 1]?.at_ms ?? 0) <= event.at_ms,
        ),
      'The events are not ordered by at_ms.',
    ),
});

export type ItemHistoryRow = z.infer<typeof row>;

/**
 * Each corpus item's history, as
 * apps/eval/dataset/src/builders/lookup-context.ts writes it to
 * `item-history.jsonl`, asked as of a time T in epoch milliseconds. An event at or after T is after T, and no answer reads it.
 */
export class ItemHistory {
  readonly #items: ReadonlyMap<string, ItemHistoryRow>;

  constructor(rows: Iterable<ItemHistoryRow>) {
    this.#items = new Map([...rows].map((item) => [item._id, item]));
  }

  /**
   * Whether the session wrote the item before T. The events are ordered by
   * time, so the walk stops at the first at or after T and never reads it.
   */
  touchedBy(id: string, session: string, at: number): boolean {
    for (const event of this.#item(id).events) {
      if (event.at_ms >= at) return false;
      if (event.session === session) return true;
    }
    return false;
  }

  /** The item's age at T in milliseconds, or null when it was created at or after T. */
  ageAt(id: string, at: number): number | null {
    const { created_at_ms } = this.#item(id);
    return created_at_ms < at ? at - created_at_ms : null;
  }

  #item(id: string): ItemHistoryRow {
    const item = this.#items.get(id);
    if (item === undefined)
      throw new RangeError(`The item ${id} has no history.`);
    return item;
  }
}

/** Reads `item-history.jsonl` of the dataset. */
export async function readItemHistory(
  fileSystem: FileSystem,
): Promise<ItemHistory> {
  await using file = await fileSystem.open('item-history.jsonl');
  const text = await file.readFile('utf8');
  return new ItemHistory(
    text
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => row.parse(JSON.parse(line))),
  );
}
