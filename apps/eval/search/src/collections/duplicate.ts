import { CollectionLoader, HumanGrades } from '@capricious/cli/collection';
import { MtebLayout, TextDocument, TextQuery } from '@capricious/collections';

import { duplicates } from './agent-backlog.ts';

// Each query is an item's title, and the item is in the corpus, so the run
// leaves it out at retrieval and score drops it. dev is where the systems are
// compared and a change is picked; test is held out by
// decisions/duplicate-confirm.ts.
export default new CollectionLoader(
  duplicates,
  (split) => new MtebLayout({ subset: 'duplicate', split }),
  // A pair of the dataset is a 1, and the judge of the other pairs answers 0 or 1.
  new HumanGrades({ relevance: 'binary', relevanceLevel: 1 }),
  {
    ignoreIdenticalIds: true,
    splits: ['dev', 'test'],
    // Today's text of a ticket can name its duplicate, in a note written after
    // someone found it. filed opens with the repository and the title, so the
    // document has no title of its own.
    judgeLayout: (split) =>
      new MtebLayout({
        subset: 'duplicate',
        split,
        queries: new TextQuery({ text: 'filed' }),
        documents: new TextDocument({ text: 'filed' }),
      }),
  },
);
