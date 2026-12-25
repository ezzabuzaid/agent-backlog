import type { Check } from '@capricious/cli';

import built from '../collections/duplicate-judge-built.ts';
import recorded from '../collections/duplicate-judge-recorded.ts';
import sameWorkSonnet from '../judges/same-work-sonnet.ts';

// The marks are a proposal: they go to Ezz before any judge-check. A fail says
// that the judge was over a mark on these pairs, which a judge wrong on 5% of
// them is about one time in three. A pass does not prove it right, since the
// built pairs are easy. recorded has no mark: it is small, and it grows with
// each recorded closing.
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
    { collection: recorded, split: 'dev' },
  ],
} satisfies Check;
