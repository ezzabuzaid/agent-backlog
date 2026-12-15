import { anthropic } from '@ai-sdk/anthropic';
import { UmbrelaJudge } from '@capricious/assessor';
import type { Judge } from '@capricious/cli';

// Declared because an evaluation needs a judge. Until a judge stage runs, an
// unjudged document counts as not relevant. A judge run is a paid batch and
// needs Ezz's go each time (AGENTS.md).
export default {
  prompt: new UmbrelaJudge(),
  provider: anthropic.experimental_batch(),
  model: 'claude-haiku-5-5',
  providerOptions: { anthropic: { effort: 'low' } },
} satisfies Judge;
