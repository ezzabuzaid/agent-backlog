import { RowRule } from '@eltjs/elt';
import { ComputedDataset } from '@eltjs/elt-sqlite';
import { z } from 'zod';

import { destination } from '../../destination.ts';
import answers from './answers.ts';

const itemIds = z.array(z.number().int());

// Not at a full stop: what was merged in from the item that asks stands on the line of its number.
const LINE_BREAK = /\n\s*/;
const CLAUSE_BREAK = /; /;

/** `text` without each part between two breaks that names one of `asking`. */
function withoutNaming(
  asking: ReadonlySet<number>,
  text: string,
  separator: RegExp,
): string {
  let left: string | undefined;
  let gap = '';
  // A capturing group makes split() return each break after its part.
  const parts = text.split(new RegExp(`(${separator.source})`));
  for (const [at, part] of parts.entries()) {
    if (at % 2 === 1) {
      // Of the breaks around a cut, the one with the most line breaks stays.
      if (lineBreaks(part) >= lineBreaks(gap)) gap = part;
      continue;
    }
    const names = part.matchAll(/#(\d+)/g);
    if (names.some(([, id]) => asking.has(Number(id)))) continue;
    left = left === undefined ? part : left + gap + part;
    gap = '';
  }
  return left ?? '';
}

function lineBreaks(text: string): number {
  return text.split('\n').length - 1;
}

export default new ComputedDataset({
  into: destination,
  name: 'gold_duplicates_answer_texts',
  description:
    'Each item of gold_duplicates_answers with the title and the text it has in the corpus, which do not name the items that ask for it.',
  from: [answers],
  compute: new RowRule({
    // Raise it whenever withoutNaming() or a break changes, so each text is made again.
    madeBy: 'answer texts 2',
    key: {
      name: 'item',
      description: 'The id of the item that answers, as text.',
      columns: ['item_id'],
    },
    reads: {
      item_id: 'integer',
      title: 'text',
      description: 'text',
      query_item_ids: 'text',
    },
    output: {
      item_id: {
        type: 'integer',
        description:
          'The item that answers, as gold_duplicates_answers names it.',
      },
      title: {
        type: 'text',
        description:
          'The title of the item without each clause, up to a semicolon, that names an item that asks for it. It is empty when the title has no other clause.',
      },
      text: {
        type: 'text',
        description:
          'The description of the item without each line that names an item that asks for it, since that line was written after the item that asks and gives the answer away. It is empty when the description has no other line.',
      },
    },
    compute: ({ item_id, title, description, query_item_ids }) => {
      const asking = new Set(itemIds.parse(JSON.parse(query_item_ids)));
      return {
        value: {
          item_id,
          title: withoutNaming(asking, title, CLAUSE_BREAK),
          text: withoutNaming(asking, description, LINE_BREAK),
        },
      };
    },
  }),
});
