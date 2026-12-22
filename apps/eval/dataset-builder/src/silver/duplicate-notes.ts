import {
  type LoadedRow,
  type RuleResult,
  type RuleValues,
  UniformRule,
} from '@eltjs/elt';
import { ComputedDataset } from '@eltjs/elt-sqlite';
import { z } from 'zod';

import { backlogItems } from '../bronze/agent-backlog.ts';
import { destination } from '../destination.ts';

// Raise it whenever the way a note is read changes, so each description is read again.
const ruleVersion = 2;

const SENTENCE_BREAK = /(?<=[.;])\s+|\n\s*/;

// A possessive ("#3753's rule") names a part of an item, so it is no note.
const note = String.raw`\b(?:(?<same_work>dup(?:licate)? of|(?:the )?same as)|(?<taken_over>superseded by|(?:merged|folded) into|subsumed (?:by|into|in)|replaced by|covered (?:by|in))) #(?<named>\d+)(?!\d|['’]s)`;
const beforeNote = String.raw`(?:closed|done|removed|\d{4}-\d{2}-\d{2}|\([^()]*\)|as an?|[:,])\s*`;

// Elsewhere in a sentence the words speak of another item or deny the note ("#7107 closed as a duplicate of #7714", "Not folded into #8665").
const CLOSED_SENTENCE = new RegExp(
  String.raw`^closed\b(?:(?!\bnot\b)[^.#])*?${note}`,
  'i',
);
const OPENING_NOTE = new RegExp(`^(?:${beforeNote})*${note}`, 'i');

function firstNote(
  description: string,
): Pick<RuleValues<Output>, 'named_item_id' | 'note_kind'> {
  for (const sentence of description.split(SENTENCE_BREAK)) {
    const found = (
      CLOSED_SENTENCE.exec(sentence) ?? OPENING_NOTE.exec(sentence)
    )?.groups;
    if (found)
      return {
        named_item_id: Number(found['named']),
        note_kind: found['same_work'] ? 'same_work' : 'taken_over',
      };
  }
  return {};
}

const output = {
  item_id: {
    type: 'integer',
    description: 'The backlog item, as bronze backlog_items names it.',
  },
  named_item_id: {
    type: 'integer',
    description:
      'The item the first duplicate note of the description names; NULL when it has none. A note counts when it speaks of its own item: it opens its sentence, after no more than closing words, a date or a bracketed remark, or its sentence starts with Closed and names no other item before it.',
  },
  note_kind: {
    type: 'text',
    description:
      'What that note says of the two items: same_work (duplicate of, dup of or same as #N) or taken_over (superseded by, merged or folded into, subsumed by, replaced by or covered by #N); NULL when it has none.',
  },
} as const;

type Output = typeof output;

const reads = ['id', 'description'] as const;
type Reads = typeof reads;

const item = z.object({
  id: z.number().int(),
  description: z.string(),
});
type Item = z.infer<typeof item>;

/**
 * The item each backlog item's description names as the same work, or as the
 * one that took it over.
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
    return inputs.map(({ id, description }) => ({
      value: { item_id: id, ...firstNote(description) },
    }));
  }
}

export default new ComputedDataset({
  into: destination,
  name: 'silver_duplicate_notes',
  description:
    'Each backlog item of bronze with the item its description names as the same work or as the one that took it over, if any.',
  from: [backlogItems],
  compute: new DuplicateNotes(),
});
