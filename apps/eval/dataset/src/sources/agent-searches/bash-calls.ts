import type { ObservationResult, Trajectory } from '@deepagents/trajectory';

/**
 * `at` is the step's time, shared by every call of the step: an event an
 * earlier call of the step wrote can fall after it, but none that ran after
 * falls before it.
 */
export type BashCall = {
  readonly command: string;
  readonly output: string;
  readonly at: string;
};

export function bashTranscripts(trajectory: Trajectory): BashCall[][] {
  return [trajectory, ...(trajectory.subagent_trajectories ?? [])].map(
    ({ steps }) => steps.flatMap(answeredBashCommands),
  );
}

function answeredBashCommands(step: Trajectory['steps'][number]): BashCall[] {
  if (step.source !== 'agent') return [];
  return (step.tool_calls ?? []).flatMap((call) => {
    const { command } = call.arguments;
    const result = step.observation?.results.find(
      ({ source_call_id }) => source_call_id === call.tool_call_id,
    );
    if (call.function_name !== 'Bash' || typeof command !== 'string') return [];
    if (!result) return [];
    if (!step.timestamp)
      throw new Error(
        `The agent step ${step.step_id} that ran ${call.tool_call_id} has no timestamp.`,
      );
    return [{ command, output: text(result.content), at: step.timestamp }];
  });
}

function text(content: ObservationResult['content']): string {
  if (typeof content === 'string') return content;
  return (content ?? [])
    .flatMap((part) => (part.type === 'text' ? [part.text] : []))
    .join('\n');
}
