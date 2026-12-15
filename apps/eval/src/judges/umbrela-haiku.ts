import { anthropic } from '@ai-sdk/anthropic';
import { UmbrelaJudge } from '@capricious/assessor';
import type { Judge } from '@capricious/cli';

// The judge of every evaluation. It graded lookup-search@dev's pool once
// (#8281 step B, bb25bc9); where no judge stage has run, an unjudged document
// counts as not relevant. A judge run is a paid batch and needs Ezz's go each
// time (AGENTS.md).
export default {
  prompt: new UmbrelaJudge(),
  provider: anthropic.experimental_batch(),
  model: 'claude-haiku-5-5',
  providerOptions: { anthropic: { effort: 'low' } },
} satisfies Judge;
