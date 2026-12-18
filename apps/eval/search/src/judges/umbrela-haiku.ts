import { anthropic } from '@ai-sdk/anthropic';
import { UmbrelaJudge } from '@capricious/assessor';
import type { Judge } from '@capricious/cli';
import { Route, WaitForEnd } from '@zukhruf/batch';
import { AnthropicTokenCounter } from '@zukhruf/batch/anthropic';

// The judge of the lookup evaluations, whose shown-pick labels it checks
// (#8281 step B). A judge run is a paid batch and needs Ezz's go each time
// (AGENTS.md).
export default {
  prompt: new UmbrelaJudge(),
  sending: new WaitForEnd(
    new Route({
      api: anthropic.experimental_batch(),
      model: 'claude-haiku-5-5',
      providerOptions: { anthropic: { effort: 'low' } },
      counter: new AnthropicTokenCounter(),
    }),
  ),
  // Haiku 5.5 takes no temperature: @ai-sdk/anthropic 4.0.120 lists its
  // sampling as unsupported and drops a temperature with a warning, and
  // Anthropic takes no seed.
  sampling: { kind: 'fixed' },
  // The reply is { "rationale": "…", "score": n }; the default would be the
  // model's 128,000.
  maxOutputTokens: 4096,
} satisfies Judge;
