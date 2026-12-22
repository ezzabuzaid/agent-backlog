import { hash } from 'node:crypto';

import {
  type LoadedRow,
  type RuleResult,
  type RuleValues,
  UniformRule,
} from '@eltjs/elt';
import { ComputedDataset } from '@eltjs/elt-sqlite';
import { z } from 'zod';

import type { Declaration } from './warehouse.ts';

// Raise it whenever normalize() or searchId() changes, so each search is made
// again.
const ruleVersion = 1;

const output = {
  search_id: {
    type: 'text',
    description:
      'The id of the search: search- and the first 16 hex characters of the SHA-256 of the JSON array [tool_call_id, flag, query].',
  },
  session_id: {
    type: 'text',
    description: 'The session of the search.',
  },
  trajectory_id: {
    type: 'text',
    description:
      'The trajectory of the search: the session’s own id for its main transcript, agent-<id> for a subagent.',
  },
  tool_call_id: {
    type: 'text',
    description: 'The Bash tool call that ran the search.',
  },
  at: {
    type: 'text',
    description: 'When the agent wrote the step of the search, in UTC.',
  },
  flag: {
    type: 'text',
    description:
      'How the search matches: search (keywords) or similar (meaning).',
  },
  query: {
    type: 'text',
    description: 'The query of the search, as the agent wrote it.',
  },
  normalized_text: {
    type: 'text',
    description:
      'The query in Unicode NFC and lower case, trimmed, with each run of whitespace inside it one space, so searches of one text can be found.',
  },
} as const;

type Output = typeof output;

const reads = [
  'session_id',
  'trajectory_id',
  'tool_call_id',
  'at',
  'flag',
  'query',
] as const;
type Reads = typeof reads;

const search = z.object({
  session_id: z.string(),
  trajectory_id: z.string(),
  tool_call_id: z.string(),
  at: z.string(),
  flag: z.string(),
  query: z.string(),
});
type Search = z.infer<typeof search>;

/** The id and the normalized text of each search. */
export class Searches extends UniformRule<Search, Output, Reads> {
  readonly key = {
    name: 'search',
    description: 'The search, as the JSON array [tool_call_id, flag, query].',
  };
  readonly output = output;
  readonly batch = 500;
  readonly concurrency = 1;
  readonly reads = reads;

  read(row: LoadedRow<Reads[number]>): {
    readonly key: string;
    readonly input: Search;
  } {
    const input = search.parse(row);
    return { key: searchKey(input), input };
  }

  async madeBy(): Promise<string> {
    return `searches ${ruleVersion}`;
  }

  async compute(
    inputs: readonly Search[],
  ): Promise<readonly RuleResult<RuleValues<Output>>[]> {
    return inputs.map((input) => ({
      value: {
        search_id: searchId(input),
        ...input,
        normalized_text: normalize(input.query),
      },
    }));
  }
}

function searchKey({ tool_call_id, flag, query }: Search): string {
  return JSON.stringify([tool_call_id, flag, query]);
}

function searchId(input: Search): string {
  return `search-${hash('sha256', searchKey(input)).slice(0, 16)}`;
}

// toLowerCase, not toLocaleLowerCase('und'): the specification fixes it to
// Unicode's default case mapping, while the root locale's comes from the ICU
// that Node.js was built with, and one query must give one text on every host.
// NFC runs last, so the text is NFC whatever lower case returns.
function normalize(query: string): string {
  return query.trim().replace(/\s+/gu, ' ').toLowerCase().normalize('NFC');
}

export const silverSearches: Declaration = ({ ref, into }) =>
  new ComputedDataset({
    into,
    name: 'silver_searches',
    description:
      'Each search of silver_search_calls with an id that lasts and the normalized text of its query.',
    from: [ref('silver_search_calls')],
    compute: new Searches(),
  });
