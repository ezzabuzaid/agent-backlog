import type { Judge } from '@capricious/cli';

import { onClaudePlan } from './claude-plan.ts';
import sameWorkSonnet from './same-work-sonnet.ts';

// A second vote, since no person checks the first: Opus answers the question
// of same-work-sonnet.ts.
export default {
  prompt: sameWorkSonnet.prompt,
  ...onClaudePlan('claude-opus-5-6'),
} satisfies Judge;
