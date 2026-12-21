import {
  type LoadedRow,
  type RuleResult,
  type RuleValues,
  UniformRule,
} from '@eltjs/elt';
import { ComputedDataset } from '@eltjs/elt-sqlite';
import { z } from 'zod';

import type { Declaration } from './warehouse.ts';

const ruleVersion = 2;

const output = {
  item_id: {
    type: 'integer',
    description: 'The backlog item, as bronze backlog_items names it.',
  },
  title: {
    type: 'text',
    description: 'The title of the item.',
  },
  created_at_ms: {
    type: 'integer',
    description: 'When the item was filed, in milliseconds since the epoch.',
  },
} as const;

type Output = typeof output;

const reads = ['id', 'title', 'created_at_ms'] as const;
type Reads = typeof reads;

const item = z.object({
  id: z.number().int(),
  title: z.string(),
  created_at_ms: z.number().int(),
});
type Item = z.infer<typeof item>;

/**
 * The facts of each bronze backlog item that silver views join. An elt-sqlite
 * View reads only its own file, so a rule carries them out of bronze.
 */
export class BacklogItems extends UniformRule<Item, Output, Reads> {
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
    return `backlog items ${ruleVersion}`;
  }

  async compute(
    inputs: readonly Item[],
  ): Promise<readonly RuleResult<RuleValues<Output>>[]> {
    return inputs.map(({ id, title, created_at_ms }) => ({
      value: { item_id: id, title, created_at_ms },
    }));
  }
}

export const silverBacklogItems: Declaration = ({ ref, into }) =>
  new ComputedDataset({
    into,
    name: 'silver_backlog_items',
    description:
      'Each backlog item of bronze with the facts of it that silver views join.',
    from: [ref('backlog_items')],
    compute: new BacklogItems(),
  });
