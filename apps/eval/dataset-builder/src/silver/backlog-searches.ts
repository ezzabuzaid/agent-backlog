import { hash } from 'node:crypto';

import {
  type LoadedRow,
  type RuleValues,
  type TableRuleResult,
  UniformTableRule,
} from '@eltjs/elt';
import { ComputedDataset } from '@eltjs/elt-sqlite';
import shellPackage from '@zukhruf/shell/package.json' with { type: 'json' };
import { z } from 'zod';

import { toolCalls } from '../bronze/coding-agent-sessions.ts';
import { destination } from '../destination.ts';
import {
  NounVerbCli,
  type Search,
  VerbCli,
} from './backlog-cli/backlog-cli.ts';
import { RecordedLine } from './backlog-cli/recorded-line.ts';

// Raise it whenever a CLI, a recorded line or this rule changes the searches of
// an unchanged tool call, so each one is parsed again.
const ruleVersion = 3;

const clis = [new VerbCli(), new NounVerbCli()];

const output = {
  search_id: {
    type: 'text',
    description:
      'The id of the search: search- and the first 16 hex characters of the SHA-256 of the JSON array [tool_call_id, flag, query], so a search that its line repeats has one id.',
  },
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
      'The Bash tool call that ran the command line; the searches of one line share it.',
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
  flag: {
    type: 'text',
    description:
      'How the search matches: search (keywords) or similar (meaning).',
  },
  query: {
    type: 'text',
    description: 'The query of the search, as the agent wrote it.',
  },
} as const;

const place = {} as const;

type Output = typeof output;
type Place = typeof place;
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
] as const;
type Reads = typeof reads;

const returnedCall = z.object({
  session_id: z.string(),
  trajectory_id: z.string(),
  tool_call_id: z.string(),
  step_id: z.number(),
  timestamp: z.string(),
  arguments: z.string(),
});

const bashArguments = z.object({ command: z.string() });

type ToolCall = Omit<z.infer<typeof returnedCall>, 'arguments'> & {
  readonly command: string;
};

/** Each agent-backlog search of a Bash command line, in the order the line runs them. */
class AgentBacklogSearches extends UniformTableRule<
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
  readonly place = place;
  readonly batch = 500;
  readonly concurrency = 1;
  readonly reads = reads;

  read(
    row: LoadedRow<Reads[number]>,
  ): { readonly key: string; readonly input: ToolCall } | null {
    if (row.tool !== 'Bash' || row.status !== 'returned') return null;
    const { arguments: json, ...call } = returnedCall.parse(row);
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
      input: { ...call, command: parsed.data.command },
    };
  }

  async madeBy(): Promise<string> {
    // The shell parser reads the command lines, so its release can change
    // the searches of an unchanged line too.
    return `agent-backlog searches ${ruleVersion}, @zukhruf/shell ${shellPackage.version}`;
  }

  async compute(
    inputs: readonly ToolCall[],
  ): Promise<readonly TableRuleResult<Part>[]> {
    const results: TableRuleResult<Part>[] = [];
    for (const input of inputs) results.push(await this.#findSearches(input));
    return results;
  }

  async #findSearches({
    command,
    ...call
  }: ToolCall): Promise<TableRuleResult<Part>> {
    const parts: Part[] = [];
    for await (const args of new RecordedLine(command).runs('agent-backlog'))
      for (const cli of clis) {
        const search = cli.search(args);
        if (search)
          parts.push({
            search_id: this.#identify(call.tool_call_id, search),
            ...call,
            ...search,
          });
      }
    const [first, ...rest] = parts;
    return first === undefined ? { empty: true } : { parts: [first, ...rest] };
  }

  #identify(toolCallId: string, { flag, query }: Search): string {
    const key = JSON.stringify([toolCallId, flag, query]);
    return `search-${hash('sha256', key).slice(0, 16)}`;
  }
}

export default new ComputedDataset({
  into: destination,
  name: 'silver_backlog_searches',
  description:
    'Each Bash tool call whose command line names agent-backlog; silver_backlog_searches_parts holds one row for each agent-backlog search the line ran, seq being its place among them.',
  from: [toolCalls],
  compute: new AgentBacklogSearches(),
});

export const backlogSearchesParts = destination.table(
  'silver_backlog_searches_parts',
);
