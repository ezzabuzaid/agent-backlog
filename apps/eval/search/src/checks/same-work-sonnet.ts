import type { Check } from '@capricious/cli';

import built from '../collections/duplicate-judge-built.ts';
import recorded from '../collections/duplicate-judge-recorded.ts';
import sameWorkSonnet from '../judges/same-work-sonnet.ts';

// The marks are Ezz's choice (#9550). A fail on a split says that the judge was
// over a mark on its pairs, which a judge wrong on 5% of them is about one time
// in three. A pass does not prove it right, since the built pairs are easy.
// test is for one use, after a pass on dev: a judge changed because of its
// answers there is fitted to them. Capricious does not enforce this. recorded
// has no mark: it is small, and it grows with each recorded closing.
export default {
  judge: sameWorkSonnet,
  parts: [
    {
      collection: built,
      split: 'dev',
      pass: {
        falsePositives: { atMost: 2, of: 28 },
        falseNegatives: { atMost: 2, of: 34 },
      },
    },
    {
      collection: built,
      split: 'test',
      pass: {
        falsePositives: { atMost: 2, of: 28 },
        falseNegatives: { atMost: 2, of: 34 },
      },
    },
    { collection: recorded, split: 'dev' },
  ],
} satisfies Check;
