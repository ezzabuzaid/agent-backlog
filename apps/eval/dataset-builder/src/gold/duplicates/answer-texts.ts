import {
  type LoadedRow,
  type RuleResult,
  type RuleValues,
  UniformRule,
} from '@eltjs/elt';
import { ComputedDataset } from '@eltjs/elt-sqlite';
import { z } from 'zod';

import { destination } from '../../destination.ts';
import answers from './answers.ts';

// Raise it whenever withoutNotes() changes, so each text is made again.
const ruleVersion = 1;

// Not at a semicolon: what a closing note says after one is part of the note.
const SENTENCE_BREAK = /(?<=\.)\s+|\n\s*/;

const output = {
  item_id: {
    type: 'integer',
    description: 'The item that answers, as gold_duplicates_answers names it.',
  },
  text: {
    type: 'text',
    description:
      'The description of the item without each sentence that names an item that asks for it, since that sentence was written after the item that asks and gives the answer away. It is empty when the description has no other sentence.',
  },
} as const;

type Output = typeof output;

const reads = ['item_id', 'description', 'query_item_ids'] as const;
type Reads = typeof reads;

const answer = z.object({
  item_id: z.number().int(),
  description: z.string(),
  query_item_ids: z
    .string()
    .transform((json): unknown => JSON.parse(json))
    .pipe(z.array(z.number().int())),
});
type Answer = z.infer<typeof answer>;

/** The text of each answer, without the sentences that name who asks for it. */
class AnswerTexts extends UniformRule<Answer, Output, Reads> {
  readonly key = {
    name: 'item',
    description: 'The id of the item that answers, as text.',
  };
  readonly output = output;
  readonly batch = 500;
  readonly concurrency = 1;
  readonly reads = reads;

  read(row: LoadedRow<Reads[number]>): {
    readonly key: string;
    readonly input: Answer;
  } {
    const input = answer.parse(row);
    return { key: String(input.item_id), input };
  }

  async madeBy(): Promise<string> {
    return `answer texts ${ruleVersion}`;
  }

  async compute(
    inputs: readonly Answer[],
  ): Promise<readonly RuleResult<RuleValues<Output>>[]> {
    return inputs.map((input) => ({
      value: { item_id: input.item_id, text: withoutNotes(input) },
    }));
  }
}

function withoutNotes({ description, query_item_ids }: Answer): string {
  const asking = new Set(query_item_ids);
  let text: string | undefined;
  let gap = '';
  // A capturing group makes split() return each break after its sentence.
  const parts = description.split(new RegExp(`(${SENTENCE_BREAK.source})`));
  for (const [at, part] of parts.entries()) {
    if (at % 2 === 1) {
      // Of the breaks around a cut, the one with the most line breaks stays.
      if (lineBreaks(part) >= lineBreaks(gap)) gap = part;
      continue;
    }
    const names = part.matchAll(/#(\d+)/g);
    if (names.some(([, id]) => asking.has(Number(id)))) continue;
    text = text === undefined ? part : text + gap + part;
    gap = '';
  }
  return text ?? '';
}

function lineBreaks(text: string): number {
  return text.split('\n').length - 1;
}

export default new ComputedDataset({
  into: destination,
  name: 'gold_duplicates_answer_texts',
  description:
    'Each item of gold_duplicates_answers with the text it has in the corpus, which does not name the items that ask for it.',
  from: [answers],
  compute: new AnswerTexts(),
});
