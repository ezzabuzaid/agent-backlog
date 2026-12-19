import {
  type LoadedRow,
  type RuleResult,
  type RuleValues,
  UniformRule,
} from '@eltjs/elt';
import { ComputedDataset } from '@eltjs/elt-sqlite';
import { z } from 'zod';

import type { Declaration } from './warehouse.ts';

// Raise it whenever normalize() changes, so each text is made again.
const ruleVersion = 1;

const output = {
  session_id: {
    type: 'text',
    description: 'The session of the lookup.',
  },
  trajectory_id: {
    type: 'text',
    description:
      'The trajectory of the lookup: the session’s own id for its main transcript, agent-<id> for a subagent.',
  },
  pick_tool_call_id: {
    type: 'text',
    description: 'The Bash tool call that ran the pick of the lookup.',
  },
  pick_seq: {
    type: 'integer',
    description:
      'The place of the pick among the agent-backlog calls of its command line.',
  },
  normalized_text: {
    type: 'text',
    description:
      'The query of the lookup in Unicode NFC and lower case, trimmed, with each run of whitespace inside it one space: the text that names a query, whose role every lookup of it shares.',
  },
} as const;

type Output = typeof output;

const reads = [
  'session_id',
  'trajectory_id',
  'pick_tool_call_id',
  'pick_seq',
  'query',
] as const;
type Reads = typeof reads;

const lookup = z.object({
  session_id: z.string(),
  trajectory_id: z.string(),
  pick_tool_call_id: z.string(),
  pick_seq: z.number().int(),
  query: z.string(),
});
type Lookup = z.infer<typeof lookup>;

/** The normalized text of the query of each lookup. */
export class QueryTexts extends UniformRule<Lookup, Output, Reads> {
  readonly key = {
    name: 'lookup',
    description:
      'The lookup, as the JSON array [session_id, trajectory_id, pick_tool_call_id, pick_seq] of its pick.',
  };
  readonly output = output;
  readonly batch = 500;
  readonly concurrency = 1;
  readonly reads = reads;

  read(
    row: LoadedRow<Reads[number]>,
  ): { readonly key: string; readonly input: Lookup } | null {
    const input = lookup.parse(row);
    return {
      key: JSON.stringify([
        input.session_id,
        input.trajectory_id,
        input.pick_tool_call_id,
        input.pick_seq,
      ]),
      input,
    };
  }

  async madeBy(): Promise<string> {
    return `query texts ${ruleVersion}`;
  }

  async compute(
    inputs: readonly Lookup[],
  ): Promise<readonly RuleResult<RuleValues<Output>>[]> {
    return inputs.map(({ query, ...where }) => ({
      value: { ...where, normalized_text: normalize(query) },
    }));
  }
}

// toLowerCase, not toLocaleLowerCase('und'): the specification fixes it to
// Unicode's default case mapping, while the root locale's comes from the ICU
// that Node.js was built with, and the role hashes this text on every host.
// NFC runs last, so the text is NFC whatever lower case returns.
function normalize(query: string): string {
  return query.trim().replace(/\s+/gu, ' ').toLowerCase().normalize('NFC');
}

export const silverQueryTexts: Declaration = ({ ref, into }) =>
  new ComputedDataset({
    into,
    name: 'silver_query_texts',
    description:
      'Each lookup of silver_lookups with the normalized text of its query.',
    from: [ref('silver_lookups')],
    compute: new QueryTexts(),
  });
