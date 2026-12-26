import { UmbrelaJudge } from '@capricious/assessor';
import type { Judge } from '@capricious/cli';
import { LocalBatch } from '@zukhruf/batch';

import { ClaudePlan } from './claude-plan.ts';

// The judge of the lookup evaluations, whose collections ship no grades. A
// judge run spends the usage limits of the Claude plans and needs Ezz's go each
// time (AGENTS.md).
export default {
  prompt: new UmbrelaJudge(),
  sending: new LocalBatch({
    provider: new ClaudePlan({ env: process.env, clock: globalThis }),
    model: 'claude-haiku-5-5',
    providerOptions: { anthropic: { effort: 'low' } },
    concurrency: 8,
    // Waits out an overload or an outage of the API for about 34 minutes. A pair
    // that still fails is asked again by the next `capricious judge`.
    maxRetries: 10,
  }),
  // `$.model.complete` takes no temperature and no seed.
  sampling: { kind: 'fixed' },
  // The reply is { "rationale": "…", "score": n }; the default would be the
  // model's 128,000.
  maxOutputTokens: 4096,
} satisfies Judge;
