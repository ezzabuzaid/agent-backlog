import { createClaudeCode } from '@deepagents/providers/claude-code';

/** The models of the Claude plans, for the judges. It says on stderr when a run waits for a plan limit. */
export const claudePlan = createClaudeCode({
  clock: globalThis,
  onLimit: (state) => {
    process.stderr.write(
      state.status === 'waiting'
        ? `Claude plan: the limit is reached. Requests wait for it until ${state.until}, then the send stops.\n`
        : 'Claude plan: no request has waited two minutes for the limit any longer.\n',
    );
  },
});
