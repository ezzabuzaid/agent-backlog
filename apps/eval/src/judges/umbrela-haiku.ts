import { anthropic } from '@ai-sdk/anthropic';
import { UmbrelaJudge } from '@capricious/assessor';
import type { Judge } from '@capricious/cli';

// Declared because an evaluation needs a judge; Ezz ruled that this root's
// evaluations run none, so their holes count as not relevant.
export default {
  prompt: new UmbrelaJudge(),
  provider: anthropic.experimental_batch(),
  model: 'claude-haiku-5-5',
  providerOptions: { anthropic: { effort: 'low' } },
} satisfies Judge;
