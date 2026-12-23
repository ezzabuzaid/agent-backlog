import { hash } from 'node:crypto';

import { RowRule } from '@eltjs/elt';
import { ComputedDataset } from '@eltjs/elt-sqlite';

import { destination } from '../destination.ts';
import searchCalls from './search-calls.ts';

export default new ComputedDataset({
  into: destination,
  name: 'silver_searches',
  description:
    'Each search of silver_search_calls with an id that lasts and the normalized text of its query.',
  from: [searchCalls],
  compute: new RowRule({
    // Raise it whenever normalize() or searchId() changes, so each search is
    // made again.
    madeBy: 'searches 1',
    key: {
      name: 'search',
      description: 'The search, as the JSON array [tool_call_id, flag, query].',
      columns: ['tool_call_id', 'flag', 'query'],
    },
    reads: {
      session_id: 'text',
      trajectory_id: 'text',
      tool_call_id: 'text',
      at: 'text',
      flag: 'text',
      query: 'text',
    },
    output: {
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
    },
    compute: (search) => ({
      value: {
        search_id: searchId(search),
        ...search,
        normalized_text: normalize(search.query),
      },
    }),
  }),
});

function searchId(search: {
  tool_call_id: string;
  flag: string;
  query: string;
}) {
  const key = JSON.stringify([search.tool_call_id, search.flag, search.query]);
  return `search-${hash('sha256', key).slice(0, 16)}`;
}

// toLowerCase, not toLocaleLowerCase('und'): the specification fixes it to
// Unicode's default case mapping, while the root locale's comes from the ICU
// that Node.js was built with, and one query must give one text on every host.
// NFC runs last, so the text is NFC whatever lower case returns.
function normalize(query: string): string {
  return query.trim().replace(/\s+/gu, ' ').toLowerCase().normalize('NFC');
}
