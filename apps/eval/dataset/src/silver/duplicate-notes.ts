import {
  type LoadedRow,
  type RuleResult,
  type RuleValues,
  UniformRule,
} from '@eltjs/elt';
import { ComputedDataset } from '@eltjs/elt-sqlite';
import { z } from 'zod';

import type { Declaration } from './warehouse.ts';

// Raise it whenever DUPLICATE_NOTE changes, so each description is read again.
const ruleVersion = 1;

// Copied from src/sources/duplicate-notes.ts, which the builders still read;
// mirror a change in both until the builders read this table.
// A possessive ("#3753's rule") names a part of an item and "not covered by" names none, so neither counts.
const DUPLICATE_NOTE =
  /duplicates? (?:of )?#(\d+)|dup(?:licate)? of #(\d+)|same as #(\d+)|supersed(?:es|ed by) #(\d+)|(?:merged|folded) into #(\d+)(?!\d|'s)|subsumed (?:by|into|in) #(\d+)(?!\d|'s)|replaced by #(\d+)(?!\d|'s)|(?<!not )covered (?:by|in) #(\d+)(?!\d|'s)/i;

const output = {
  item_id: {
    type: 'integer',
    description: 'The backlog item, as bronze backlog_items names it.',
  },
  title: {
    type: 'text',
    description: 'The title of the item.',
  },
  named_item_id: {
    type: 'integer',
    description:
      'The item the first duplicate note of the description names (duplicate of, dup of, same as, supersedes, superseded by, merged or folded into, subsumed by, replaced by or covered by #N); NULL when it has none.',
  },
} as const;

type Output = typeof output;

const reads = ['id', 'title', 'description'] as const;
type Reads = typeof reads;

const item = z.object({
  id: z.number().int(),
  title: z.string(),
  description: z.string(),
});
type Item = z.infer<typeof item>;

/**
 * The item each backlog item's description names as its duplicate. Every item
 * takes a row, so a later step can tell whether a named item exists.
 */
export class DuplicateNotes extends UniformRule<Item, Output, Reads> {
  readonly key = {
    name: 'item',
    description: 'The id of the backlog item, as text.',
  };
  readonly output = output;
  readonly batch = 500;
  readonly concurrency = 1;
  readonly reads = reads;

  read(row: LoadedRow<Reads[number]>): {
    readonly key: string;
    readonly input: Item;
  } {
    const input = item.parse(row);
    return { key: String(input.id), input };
  }

  async madeBy(): Promise<string> {
    return `duplicate notes ${ruleVersion}`;
  }

  async compute(
    inputs: readonly Item[],
  ): Promise<readonly RuleResult<RuleValues<Output>>[]> {
    return inputs.map(({ id, title, description }) => {
      const named = DUPLICATE_NOTE.exec(description)?.slice(1).find(Boolean);
      return {
        value: {
          item_id: id,
          title,
          ...(named === undefined ? {} : { named_item_id: Number(named) }),
        },
      };
    });
  }
}

export const silverDuplicateNotes: Declaration = ({ ref, into }) =>
  new ComputedDataset({
    into,
    name: 'silver_duplicate_notes',
    description:
      'Each backlog item of bronze with the item its description names as its duplicate, if any.',
    from: [ref('backlog_items')],
    compute: new DuplicateNotes(),
  });
