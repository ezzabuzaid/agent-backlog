import type { Judge } from '@capricious/cli';
import { createClaudeCode } from '@deepagents/providers/claude-code';
import { LocalBatch } from '@zukhruf/batch';

// Says on stderr when a run waits for a plan limit.
const claudePlan = createClaudeCode({
  clock: globalThis,
  onLimit: (state) => {
    process.stderr.write(
      state.status === 'waiting'
        ? `Claude plan: the limit is reached. Requests wait for it until ${state.until}, then the send stops.\n`
        : 'Claude plan: no request has waited two minutes for the limit any longer.\n',
    );
  },
});

/**
 * How each judge asks a model of the Claude plans: everything of a judge but its
 * prompt. A grade is kept by the model, the sampling, the settings and the
 * prompt, so a change of the effort or of maxOutputTokens makes each stored
 * grade a new request.
 */
export const onClaudePlan = (model: string): Omit<Judge, 'prompt'> => ({
  sending: new LocalBatch({
    provider: claudePlan,
    model,
    providerOptions: { anthropic: { effort: 'low' } },
    concurrency: 8,
    // Waits out an overload or an outage of the API for about 34 minutes. A pair
    // that still fails is asked again by the next `capricious judge`.
    maxRetries: 10,
  }),
  // The provider refuses a temperature and a seed.
  sampling: { kind: 'fixed' },
  // The reply is { "rationale": "…", "score": n }; the default would be the
  // model's own limit, 128,000 for Haiku.
  maxOutputTokens: 4096,
});
