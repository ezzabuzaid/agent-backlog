import type { Judge } from '@capricious/cli';
import { LocalBatch } from '@zukhruf/batch';

import { ClaudePlan } from './claude-plan.ts';
import sameWorkSonnet from './same-work-sonnet.ts';

// A second vote, since no person checks the first: Opus answers the question
// of same-work-sonnet.ts.
export default {
  ...sameWorkSonnet,
  sending: new LocalBatch({
    provider: new ClaudePlan({ env: process.env, clock: globalThis }),
    model: 'claude-opus-5-6',
    providerOptions: { anthropic: { effort: 'low' } },
    concurrency: 8,
    maxRetries: 10,
  }),
} satisfies Judge;
