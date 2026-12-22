import { homedir } from 'node:os';

import { ClaudeCodeStore, claudeCodeRoot } from '@deepagents/trajectory';
import { Connection, Copy } from '@eltjs/elt';

import { CodingAgentSessionsSource } from '@agent-backlog/coding-agent-sessions';

import { destination } from '../destination.ts';

const source = new CodingAgentSessionsSource({
  store: new ClaudeCodeStore({
    root: claudeCodeRoot({ ...process.env, HOME: homedir() }),
  }),
});

export const sessions = destination.table('sessions');
export const toolCalls = destination.table('tool_calls');

export default new Connection({
  name: 'coding-agent-sessions',
  source,
  destination,
  steps: [
    new Copy(source.sessions, sessions, {
      id: 'sessions',
      syncMode: 'incremental',
      destinationSyncMode: 'append_dedup',
    }),
    new Copy(source.steps, destination.table('steps'), {
      id: 'steps',
      syncMode: 'incremental',
      destinationSyncMode: 'append_dedup',
    }),
    new Copy(source.toolCalls, toolCalls, {
      id: 'tool_calls',
      syncMode: 'incremental',
      destinationSyncMode: 'append_dedup',
    }),
  ],
});
