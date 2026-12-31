import { UmbrelaJudge } from '@capricious/assessor';
import type { Judge } from '@capricious/cli';

import { onClaudePlan } from './claude-plan.ts';

// The judge of the lookup evaluations, whose collections ship no grades.
export default {
  prompt: new UmbrelaJudge(),
  ...onClaudePlan('claude-haiku-5-5'),
} satisfies Judge;
