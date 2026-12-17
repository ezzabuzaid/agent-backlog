import type { ObservationResult, Trajectory } from '@deepagents/trajectory';

/**
 * A Bash command line, the text its call gave back, and the ISO time of the
 * agent step that ran it. Every call of one step, an assistant message, shares
 * the step's time, the time of its first entry: an event that an earlier call
 * of the same message wrote can fall after it, so a signal can miss it, but
 * none falls before it that ran after.
 */
export type BashCall = {
  readonly command: string;
  readonly output: string;
  readonly at: string;
};

/**
 * The Bash calls of each transcript, main and subagent, in order: every call
 * that has its result, as agent-plugin apps/personal/skills/housekeeping/src/session.mjs toolCalls
 * walks them.
 */
export function bashTranscripts(trajectory: Trajectory): BashCall[][] {
  return [trajectory, ...(trajectory.subagent_trajectories ?? [])].map(
    ({ steps }) => steps.flatMap(answeredBashCommands),
  );
}

/** The Bash commands of an agent step whose call has its result. */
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

/** The text of a tool result: a string, or the text of its text parts. */
function text(content: ObservationResult['content']): string {
  if (typeof content === 'string') return content;
  return (content ?? [])
    .flatMap((part) => (part.type === 'text' ? [part.text] : []))
    .join('\n');
}
