import {
  type LoadedRow,
  type RuleValues,
  type TableRuleResult,
  UniformTableRule,
} from '@eltjs/elt';
import { ComputedDataset } from '@eltjs/elt-sqlite';
import shellPackage from '@zukhruf/shell/package.json' with { type: 'json' };
import { z } from 'zod';

import {
  type BacklogCall,
  backlogCalls,
} from '../backlog-cli/command-lines.ts';
import { shows } from '../backlog-cli/shown-items.ts';
import { toolCalls } from '../bronze/coding-agent-sessions.ts';
import { destination } from '../destination.ts';

// Raise it whenever the grammar, the shown rule or this rule changes the calls
// of an unchanged tool call, so each one is parsed again.
const ruleVersion = 3;

const output = {
  session_id: {
    type: 'text',
    description: 'The session of the tool call, as bronze tool_calls names it.',
  },
  trajectory_id: {
    type: 'text',
    description:
      'The trajectory of the tool call: the session’s own id for its main transcript, agent-<id> for a subagent.',
  },
  tool_call_id: {
    type: 'text',
    description:
      'The Bash tool call that ran the command line; the calls of one line share it and its output.',
  },
  step_id: {
    type: 'integer',
    description:
      'The agent step that made the tool call, its order in the trajectory; the tool calls of one step share it.',
  },
  timestamp: {
    type: 'text',
    description: 'When the agent wrote that step, in UTC.',
  },
  kind: {
    type: 'text',
    description:
      'search (a list with a query), list (a list with no query, or one whose query the transcript does not know), pick (a command on one item) or create (a command that files an item).',
  },
  query: {
    type: 'text',
    description: 'The query of a search; NULL for the other kinds.',
  },
  flag: {
    type: 'text',
    description:
      'How a search matches: search (keywords) or similar (meaning); NULL for the other kinds.',
  },
  item_id: {
    type: 'integer',
    description: 'The item a pick names; NULL for the other kinds.',
  },
  shown_ids: {
    type: 'text',
    description:
      'For a search or a create, the JSON array of the item ids the output of its command line printed as results, in the order the output first names them; the calls of one line share that output, so a search also holds the ids a create of its line printed; NULL for the other kinds.',
  },
} as const;

type Output = typeof output;
type Place = Record<never, never>;
type Part = RuleValues<Output>;

const reads = [
  'session_id',
  'trajectory_id',
  'tool_call_id',
  'step_id',
  'timestamp',
  'tool',
  'arguments',
  'status',
  'result',
] as const;
type Reads = typeof reads;

const returnedCall = z.object({
  session_id: z.string(),
  trajectory_id: z.string(),
  tool_call_id: z.string(),
  step_id: z.number(),
  timestamp: z.string(),
  arguments: z.string(),
  result: z.string(),
});

const bashArguments = z.object({ command: z.string() });

type ToolCall = Omit<z.infer<typeof returnedCall>, 'arguments' | 'result'> & {
  readonly command: string;
  readonly output: string;
};

/** Each agent-backlog call of a Bash command line, in the order the line runs them. */
class AgentBacklogCalls extends UniformTableRule<
  ToolCall,
  Output,
  Place,
  Reads
> {
  readonly key = {
    name: 'tool_call',
    description:
      'The tool call, as the JSON array [session_id, trajectory_id, tool_call_id] of the key of bronze tool_calls.',
  };
  readonly output = output;
  readonly place = {};
  readonly batch = 500;
  readonly concurrency = 1;
  readonly reads = reads;

  read(
    row: LoadedRow<Reads[number]>,
  ): { readonly key: string; readonly input: ToolCall } | null {
    if (row.tool !== 'Bash' || row.status !== 'returned') return null;
    const { arguments: json, result, ...call } = returnedCall.parse(row);
    const parsed = bashArguments.safeParse(JSON.parse(json));
    // So the other tool calls, most of bronze, take no output row.
    if (!parsed.success || !parsed.data.command.includes('agent-backlog'))
      return null;
    return {
      key: JSON.stringify([
        call.session_id,
        call.trajectory_id,
        call.tool_call_id,
      ]),
      input: { ...call, command: parsed.data.command, output: result },
    };
  }

  async madeBy(): Promise<string> {
    // The shell parser reads the command lines, so its release can change
    // the calls of an unchanged line too.
    return `agent-backlog calls ${ruleVersion}, @zukhruf/shell ${shellPackage.version}`;
  }

  async compute(
    inputs: readonly ToolCall[],
  ): Promise<readonly TableRuleResult<Part>[]> {
    const results: TableRuleResult<Part>[] = [];
    for (const input of inputs) results.push(await parts(input));
    return results;
  }
}

async function parts(call: ToolCall): Promise<TableRuleResult<Part>> {
  const { command, output: lineOutput, ...where } = call;
  const [first, ...rest] = (await backlogCalls(command)).map((found) => ({
    ...where,
    ...columns(found, lineOutput),
  }));
  if (first === undefined) return { empty: true };
  return { parts: [first, ...rest] };
}

function columns(call: BacklogCall, lineOutput: string): Part {
  switch (call.kind) {
    case 'search':
      return {
        kind: 'search',
        query: call.search.query,
        flag: call.search.flag,
        shown_ids: JSON.stringify(shownIds(lineOutput)),
      };
    case 'list':
      return { kind: 'list' };
    case 'pick':
      return { kind: 'pick', item_id: call.id };
    case 'create':
      return {
        kind: 'create',
        shown_ids: JSON.stringify(shownIds(lineOutput)),
      };
  }
}

/** Every number of the output that the shown rule takes for a printed result. */
function shownIds(lineOutput: string): number[] {
  const numbers = new Set(
    (lineOutput.match(/\d+/g) ?? []).map(Number).filter(Number.isSafeInteger),
  );
  return [...numbers].filter((id) => shows(lineOutput, id));
}

export default new ComputedDataset({
  into: destination,
  name: 'silver_backlog_calls',
  description:
    'Each Bash tool call whose command line names agent-backlog; silver_backlog_calls_parts holds one row for each agent-backlog call the line ran, seq being its place among them.',
  from: [toolCalls],
  compute: new AgentBacklogCalls(),
});

export const backlogCallsParts = destination.table(
  'silver_backlog_calls_parts',
);
