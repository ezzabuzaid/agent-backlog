import { View } from '@eltjs/elt-sqlite';

import { destination } from '../../destination.ts';
import builtPairs from './built-pairs.ts';
import recordedPairs from './recorded-pairs.ts';

export default new View({
  into: destination,
  name: 'gold_duplicate_judge_corpus',
  description:
    'The corpus of agent-backlog-duplicate-judge: each text that a kept pair of one of the subsets asks about, one row for a text.',
  columns: {
    _id: 'The document_id of the pair.',
    title:
      'NULL: the text holds the title, so that both sides of a pair have one form.',
    text: 'The document of the pair.',
  },
  // UNION, since two pairs can ask about one text.
  sql: `
      SELECT document_id AS _id, NULL AS title, document AS text
      FROM "${builtPairs.name}"
      WHERE kept
      UNION
      SELECT document_id, NULL, document
      FROM "${recordedPairs.name}"
      WHERE kept
    `,
});
