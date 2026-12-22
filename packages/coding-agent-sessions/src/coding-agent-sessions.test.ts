import assert from 'node:assert/strict';
import { appendFile, mkdir, rm, utimes, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { ClaudeCodeStore } from '@deepagents/trajectory';
import { Connection, Copy, Pipeline } from '@eltjs/elt';
import {
  SQLiteDestination,
  SQLiteSyncHistory,
  warehouse,
} from '@eltjs/elt-sqlite';
import { SemaphoreSlim } from '@zukhruf/async';
import { TemporaryFiles } from '@zukhruf/fs';
import { open } from '@zukhruf/sqlite-open';

import { CodingAgentSessionsSource } from './index.ts';

const dayMs = 86_400_000;
const A = '7f1c2a90-0000-4000-8000-0000000000a1';
const B = '7f1c2a90-0000-4000-8000-0000000000b2';
const C = '7f1c2a90-0000-4000-8000-0000000000c3';
const D = '7f1c2a90-0000-4000-8000-0000000000d4';

// The entries below take their shape from @deepagents/trajectory's own
// fixtures (src/claude-code.integration.test.ts: typed, assistant,
// toolResult), as Claude Code 2.1.332 writes them.
type Entry = Record<string, unknown>;

function typed(sessionId: string, at: Date, text: string, more: Entry = {}) {
  return {
    parentUuid: null,
    isSidechain: false,
    type: 'user',
    message: { role: 'user', content: text },
    uuid: `u-${text}`,
    timestamp: at.toISOString(),
    origin: { kind: 'human' },
    promptSource: 'typed',
    userType: 'external',
    entrypoint: 'cli',
    cwd: '/work',
    sessionId,
    version: '2.1.332',
    ...more,
  };
}

function assistant(
  sessionId: string,
  at: Date,
  messageId: string,
  block: Entry,
  more: Entry = {},
) {
  return {
    parentUuid: null,
    isSidechain: false,
    message: {
      model: 'claude-opus-5-5',
      id: messageId,
      type: 'message',
      role: 'assistant',
      content: [block],
      stop_reason: block.type === 'tool_use' ? 'tool_use' : 'end_turn',
    },
    requestId: `req-${messageId}`,
    type: 'assistant',
    uuid: `u-${messageId}`,
    timestamp: at.toISOString(),
    userType: 'external',
    entrypoint: 'cli',
    cwd: '/work',
    sessionId,
    version: '2.1.332',
    ...more,
  };
}

function toolResult(
  sessionId: string,
  at: Date,
  toolUseId: string,
  content: string,
  more: Entry = {},
) {
  return {
    parentUuid: null,
    isSidechain: false,
    type: 'user',
    message: {
      role: 'user',
      content: [
        {
          tool_use_id: toolUseId,
          type: 'tool_result',
          content,
          is_error: false,
          ...more,
        },
      ],
    },
    uuid: `u-result-${toolUseId}`,
    timestamp: at.toISOString(),
    toolUseResult: { stdout: content },
    userType: 'external',
    entrypoint: 'cli',
    cwd: '/work',
    sessionId,
    version: '2.1.332',
  };
}

const lines = (entries: readonly Entry[]) =>
  entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n';

// A transcript at projects/<project>/<id>.jsonl, last changed at `changed`.
async function transcript(
  root: string,
  project: string,
  id: string,
  entries: readonly Entry[],
  changed: Date,
) {
  const path = join(root, 'projects', project, `${id}.jsonl`);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, lines(entries));
  await utimes(path, changed, changed);
  return path;
}

// Session A: a prompt, a call that starts a subagent, and its result, with the
// subagent's own transcript and meta file.
async function sessionWithSubagent(root: string, at: Date) {
  const main = await transcript(
    root,
    '-work',
    A,
    [
      typed(A, at, 'explore the repo'),
      assistant(A, at, 'msg-1', {
        type: 'tool_use',
        id: 'toolu-agent',
        name: 'Agent',
        input: { description: 'Explore', prompt: 'map the repo' },
      }),
      toolResult(A, at, 'toolu-agent', 'The repo has two packages.'),
    ],
    at,
  );
  const subagents = join(root, 'projects', '-work', A, 'subagents');
  await mkdir(subagents, { recursive: true });
  const subagent = join(subagents, 'agent-a1b2c3.jsonl');
  await writeFile(
    subagent,
    lines([
      typed(A, at, 'map the repo', { isSidechain: true, agentId: 'a1b2c3' }),
      assistant(
        A,
        at,
        'msg-s1',
        { type: 'text', text: 'The repo has two packages.' },
        { isSidechain: true, agentId: 'a1b2c3' },
      ),
    ]),
  );
  // A session changes when any of its transcripts does (@deepagents/trajectory 7.121.3).
  await utimes(subagent, at, at);
  await writeFile(
    join(subagents, 'agent-a1b2c3.meta.json'),
    JSON.stringify({ agentType: 'Explore', toolUseId: 'toolu-agent' }),
  );
  return main;
}

// Session B: a headless run (claude -p) in another folder.
function headlessSession(root: string, at: Date) {
  return transcript(
    root,
    '-other',
    B,
    [
      typed(B, at, 'say hi', { entrypoint: 'sdk-cli', cwd: '/other' }),
      assistant(
        B,
        at,
        'msg-b1',
        { type: 'text', text: 'hi' },
        { entrypoint: 'sdk-cli', cwd: '/other' },
      ),
    ],
    at,
  );
}

// A pipeline that copies every stream of a Claude Code store at `root` into a
// SQLite file in `directory`.
function copy(root: string, directory: string) {
  const source = new CodingAgentSessionsSource({
    store: new ClaudeCodeStore({ root }),
  });
  const out = join(directory, 'out.sqlite');
  const destination = new SQLiteDestination({ path: out });
  {
    using database = open(out);
    warehouse.apply(database, { rows: 'keep' });
  }
  const pipeline = new Pipeline({
    clock: globalThis,
    history: new SQLiteSyncHistory(),
    connections: [
      new Connection({
        name: 'coding-agent-sessions',
        source,
        destination,
        steps: [source.sessions, source.steps, source.toolCalls].map(
          (stream) =>
            new Copy(stream, destination.table(stream.name), {
              id: stream.name,
              syncMode: 'incremental',
              destinationSyncMode: 'append_dedup',
            }),
        ),
      }),
    ],
    admission: new SemaphoreSlim(1),
  });
  const read = (sql: string) => {
    using database = open(out, { readOnly: true });
    return database
      .prepare(sql)
      .all()
      .map((row) => ({ ...row }));
  };
  const written = async () =>
    Object.fromEntries(
      (await pipeline.run()).map(({ copy, count, deleted }) => [
        copy.from.name,
        { count, deleted },
      ]),
    );
  return { source, read, written };
}

const sessionsQuery =
  'select session_id, agent, cwd, headless, started_at, changed_at from sessions order by session_id';
const stepsQuery =
  'select session_id, trajectory_id, step_id, source, timestamp, message, model from steps order by session_id, trajectory_id, step_id';

test('a copy loads one row per session and one per step of it and of its subagents', async () => {
  await using dir = await new TemporaryFiles().directory('sessions-load-');
  const at = new Date(Date.now() - dayMs);
  const iso = at.toISOString();
  await sessionWithSubagent(dir.path, at);
  await headlessSession(dir.path, at);
  // Claude Code has written only bookkeeping to this transcript so far.
  await transcript(
    dir.path,
    '-work',
    C,
    [{ type: 'permission-mode', permissionMode: 'default', sessionId: C }],
    at,
  );
  const { source, read, written } = copy(dir.path, dir.path);

  const counts = await written();

  assert.equal(source.identity, 'coding-agent-sessions:claude-code');
  assert.deepEqual(counts, {
    sessions: { count: 2, deleted: 0 },
    steps: { count: 6, deleted: 0 },
    tool_calls: { count: 1, deleted: 0 },
  });
  assert.deepEqual(read(sessionsQuery), [
    {
      session_id: A,
      agent: 'claude-code',
      cwd: '/work',
      headless: 0,
      started_at: iso,
      changed_at: iso,
    },
    {
      session_id: B,
      agent: 'claude-code',
      cwd: '/other',
      headless: 1,
      started_at: iso,
      changed_at: iso,
    },
  ]);
  const step = (
    session_id: string,
    trajectory_id: string,
    step_id: number,
    source: string,
    message: string,
    model: string | null,
  ) => ({
    session_id,
    trajectory_id,
    step_id,
    source,
    timestamp: iso,
    message,
    model,
  });
  assert.deepEqual(read(stepsQuery), [
    step(A, A, 1, 'user', 'explore the repo', null),
    step(A, A, 2, 'agent', '', 'claude-opus-5-5'),
    step(A, 'agent-a1b2c3', 1, 'user', 'map the repo', null),
    step(
      A,
      'agent-a1b2c3',
      2,
      'agent',
      'The repo has two packages.',
      'claude-opus-5-5',
    ),
    step(B, B, 1, 'user', 'say hi', null),
    step(B, B, 2, 'agent', 'hi', 'claude-opus-5-5'),
  ]);
});

// Session D: a call that returned, one whose result failed, one that starts
// a subagent that makes a call of its own, and a last one the session
// stopped before its result came back.
async function sessionWithToolCalls(root: string, at: Date, later: Date) {
  await transcript(
    root,
    '-work',
    D,
    [
      typed(D, at, 'fix the build'),
      assistant(D, at, 'msg-d1', {
        type: 'tool_use',
        id: 'toolu-test',
        name: 'Bash',
        input: { command: 'npm test' },
      }),
      toolResult(D, at, 'toolu-test', 'all tests passed'),
      assistant(D, at, 'msg-d2', {
        type: 'tool_use',
        id: 'toolu-build',
        name: 'Bash',
        input: { command: 'npm run build' },
      }),
      toolResult(D, at, 'toolu-build', 'Exit code 1', { is_error: true }),
      assistant(D, at, 'msg-d3', {
        type: 'tool_use',
        id: 'toolu-agent-d',
        name: 'Agent',
        input: { description: 'Find', prompt: 'find the error' },
      }),
      toolResult(D, at, 'toolu-agent-d', 'It is in a.ts.'),
      assistant(D, later, 'msg-d4', {
        type: 'tool_use',
        id: 'toolu-read',
        name: 'Read',
        input: { file_path: '/work/a.ts' },
      }),
    ],
    later,
  );
  const subagents = join(root, 'projects', '-work', D, 'subagents');
  await mkdir(subagents, { recursive: true });
  const sidechain = { isSidechain: true, agentId: 'd4e5f6' };
  await writeFile(
    join(subagents, 'agent-d4e5f6.jsonl'),
    lines([
      typed(D, at, 'find the error', sidechain),
      assistant(
        D,
        at,
        'msg-s2',
        {
          type: 'tool_use',
          id: 'toolu-grep',
          name: 'Grep',
          input: { pattern: 'error' },
        },
        sidechain,
      ),
      { ...toolResult(D, at, 'toolu-grep', 'a.ts:1'), ...sidechain },
    ]),
  );
  await writeFile(
    join(subagents, 'agent-d4e5f6.meta.json'),
    JSON.stringify({ agentType: 'Explore', toolUseId: 'toolu-agent-d' }),
  );
}

test('a copy loads one row per tool call of a session and of its subagents, with its result or without one', async () => {
  await using dir = await new TemporaryFiles().directory('sessions-tools-');
  const at = new Date(Date.now() - dayMs);
  const later = new Date(at.getTime() + 60_000);
  await sessionWithToolCalls(dir.path, at, later);
  const { read, written } = copy(dir.path, dir.path);

  const counts = await written();

  assert.deepEqual(counts.tool_calls, { count: 5, deleted: 0 });
  assert.deepEqual(
    read(
      'select session_id, trajectory_id, tool_call_id, step_id, timestamp, tool, arguments, status, result, is_error from tool_calls order by trajectory_id, step_id',
    ),
    [
      {
        session_id: D,
        trajectory_id: D,
        tool_call_id: 'toolu-test',
        step_id: 2,
        timestamp: at.toISOString(),
        tool: 'Bash',
        arguments: '{"command":"npm test"}',
        status: 'returned',
        result: 'all tests passed',
        is_error: 0,
      },
      {
        session_id: D,
        trajectory_id: D,
        tool_call_id: 'toolu-build',
        step_id: 3,
        timestamp: at.toISOString(),
        tool: 'Bash',
        arguments: '{"command":"npm run build"}',
        status: 'returned',
        result: 'Exit code 1',
        is_error: 1,
      },
      {
        session_id: D,
        trajectory_id: D,
        tool_call_id: 'toolu-agent-d',
        step_id: 4,
        timestamp: at.toISOString(),
        tool: 'Agent',
        arguments: '{"description":"Find","prompt":"find the error"}',
        status: 'returned',
        result: 'It is in a.ts.',
        is_error: 0,
      },
      {
        session_id: D,
        trajectory_id: D,
        tool_call_id: 'toolu-read',
        step_id: 5,
        timestamp: later.toISOString(),
        tool: 'Read',
        arguments: '{"file_path":"/work/a.ts"}',
        status: 'unreturned',
        result: null,
        is_error: null,
      },
      {
        session_id: D,
        trajectory_id: 'agent-d4e5f6',
        tool_call_id: 'toolu-grep',
        step_id: 2,
        timestamp: at.toISOString(),
        tool: 'Grep',
        arguments: '{"pattern":"error"}',
        status: 'returned',
        result: 'a.ts:1',
        is_error: 0,
      },
    ],
  );
});

// A refused call's row, as Claude Code 2.1.332 writes it: the refusal as an
// error result, and who refused on the entry itself.
function refusal(
  sessionId: string,
  at: Date,
  toolUseId: string,
  content: string,
  more: Entry,
) {
  return {
    ...toolResult(sessionId, at, toolUseId, content, { is_error: true }),
    toolUseResult: `Error: ${content}`,
    ...more,
  };
}

const refusedByHook = {
  toolDenialKind: 'permission-rule',
  permissionDecision: {
    decision: 'reject',
    source: 'hook',
    reasonType: 'hook',
    reasonCode: 'hook:PreToolUse',
  },
};

test('a call that a hook, a permission rule or the user refused is denied with the text of its refusal, and a call that ran and failed is returned', async () => {
  await using dir = await new TemporaryFiles().directory('sessions-denied-');
  const at = new Date(Date.now() - dayMs);
  const bash = (messageId: string, id: string, command: string) =>
    assistant(D, at, messageId, {
      type: 'tool_use',
      id,
      name: 'Bash',
      input: { command },
    });
  const hookText = 'PreToolUse:Bash hook error: Use the nx target instead.';
  const ruleText =
    'Permission to use Bash with command rm -rf dist has been denied.';
  const userText = "The user doesn't want to proceed with this tool use.";
  await transcript(
    dir.path,
    '-work',
    D,
    [
      typed(D, at, 'clean the build'),
      bash('msg-d1', 'toolu-hook', 'tsc'),
      refusal(D, at, 'toolu-hook', hookText, refusedByHook),
      bash('msg-d2', 'toolu-rule', 'rm -rf dist'),
      refusal(D, at, 'toolu-rule', ruleText, {
        toolDenialKind: 'permission-rule',
        permissionDecision: {
          decision: 'reject',
          source: 'config',
          reasonType: 'rule',
          ruleSource: 'userSettings',
          reasonCode: 'rule:userSettings',
        },
      }),
      bash('msg-d3', 'toolu-user', 'git clean -fd'),
      refusal(D, at, 'toolu-user', userText, {
        toolUseResult: 'User rejected tool use',
        toolDenialKind: 'user-rejected',
      }),
      bash('msg-d4', 'toolu-failed', 'npm run build'),
      toolResult(D, at, 'toolu-failed', 'Exit code 1', { is_error: true }),
    ],
    at,
  );
  const { read, written } = copy(dir.path, dir.path);

  await written();

  assert.deepEqual(
    read(
      'select tool_call_id, status, result, is_error from tool_calls order by step_id',
    ),
    [
      {
        tool_call_id: 'toolu-hook',
        status: 'denied',
        result: hookText,
        is_error: 1,
      },
      {
        tool_call_id: 'toolu-rule',
        status: 'denied',
        result: ruleText,
        is_error: 1,
      },
      {
        tool_call_id: 'toolu-user',
        status: 'denied',
        result: userText,
        is_error: 1,
      },
      {
        tool_call_id: 'toolu-failed',
        status: 'returned',
        result: 'Exit code 1',
        is_error: 1,
      },
    ],
  );
});

test('a refused call leaves a call with the same id in another trajectory of the session returned', async () => {
  await using dir = await new TemporaryFiles().directory('sessions-same-id-');
  const at = new Date(Date.now() - dayMs);
  await sessionWithSubagent(dir.path, at);
  const sidechain = { isSidechain: true, agentId: 'a1b2c3' };
  await appendFile(
    join(dir.path, 'projects', '-work', A, 'subagents', 'agent-a1b2c3.jsonl'),
    lines([
      assistant(
        A,
        at,
        'msg-s2',
        {
          type: 'tool_use',
          id: 'toolu-agent',
          name: 'Bash',
          input: { command: 'tsc' },
        },
        sidechain,
      ),
      refusal(A, at, 'toolu-agent', 'PreToolUse:Bash hook error: Use nx.', {
        ...refusedByHook,
        ...sidechain,
      }),
    ]),
  );
  const { read, written } = copy(dir.path, dir.path);

  await written();

  assert.deepEqual(
    read(
      'select trajectory_id, tool_call_id, status from tool_calls order by trajectory_id',
    ),
    [
      { trajectory_id: A, tool_call_id: 'toolu-agent', status: 'returned' },
      {
        trajectory_id: 'agent-a1b2c3',
        tool_call_id: 'toolu-agent',
        status: 'denied',
      },
    ],
  );
});

// The preview Claude Code writes into the transcript in place of an output it
// saved to the session's tool-results/ folder.
const persistedPreview = (path: string, preview: string) =>
  `<persisted-output>\nOutput too large (9.8KB). Full output saved to: ${path}\n\nPreview (first 2KB):\n${preview}\n...\n</persisted-output>`;

test('a copy loads the full text of an output saved to tool-results/ beside its preview, and null when the saved file is gone or the call is unreturned', async () => {
  await using dir = await new TemporaryFiles().directory('sessions-saved-');
  const at = new Date(Date.now() - dayMs);
  const toolResults = join(dir.path, 'projects', '-work', D, 'tool-results');
  const kept = persistedPreview(join(toolResults, 'b1kept.txt'), 'line 1');
  const gone = persistedPreview(join(toolResults, 'b2gone.txt'), 'row 1');
  await transcript(
    dir.path,
    '-work',
    D,
    [
      typed(D, at, 'show the logs'),
      assistant(D, at, 'msg-d1', {
        type: 'tool_use',
        id: 'toolu-logs',
        name: 'Bash',
        input: { command: 'cat build.log' },
      }),
      toolResult(D, at, 'toolu-logs', kept),
      assistant(D, at, 'msg-d2', {
        type: 'tool_use',
        id: 'toolu-rows',
        name: 'Bash',
        input: { command: 'cat rows.csv' },
      }),
      toolResult(D, at, 'toolu-rows', gone),
      assistant(D, at, 'msg-d3', {
        type: 'tool_use',
        id: 'toolu-ls',
        name: 'Bash',
        input: { command: 'ls' },
      }),
      toolResult(D, at, 'toolu-ls', 'build.log'),
      assistant(D, at, 'msg-d4', {
        type: 'tool_use',
        id: 'toolu-cat',
        name: 'Bash',
        input: { command: 'cat build.log' },
      }),
    ],
    at,
  );
  await mkdir(toolResults, { recursive: true });
  await writeFile(join(toolResults, 'b1kept.txt'), 'line 1\nline 2\nline 3');
  const { read, written } = copy(dir.path, dir.path);

  await written();

  assert.deepEqual(
    read(
      'select tool_call_id, status, result, persisted_output from tool_calls order by step_id',
    ),
    [
      {
        tool_call_id: 'toolu-logs',
        status: 'returned',
        result: kept,
        persisted_output: 'line 1\nline 2\nline 3',
      },
      {
        tool_call_id: 'toolu-rows',
        status: 'returned',
        result: gone,
        persisted_output: null,
      },
      {
        tool_call_id: 'toolu-ls',
        status: 'returned',
        result: 'build.log',
        persisted_output: null,
      },
      {
        tool_call_id: 'toolu-cat',
        status: 'unreturned',
        result: null,
        persisted_output: null,
      },
    ],
  );
});

test('a second pass over unchanged transcripts writes nothing, and an appended step loads alone with its session', async () => {
  await using dir = await new TemporaryFiles().directory('sessions-again-');
  const at = new Date(Date.now() - dayMs);
  const path = await headlessSession(dir.path, at);
  await sessionWithSubagent(dir.path, at);
  const { read, written } = copy(dir.path, dir.path);
  await written();

  const unchanged = await written();
  const later = new Date(at.getTime() + 60_000);
  await appendFile(path, lines([typed(B, later, 'and bye')]));
  await utimes(path, later, later);
  const appended = await written();

  assert.deepEqual(unchanged, {
    sessions: { count: 0, deleted: 0 },
    steps: { count: 0, deleted: 0 },
    tool_calls: { count: 0, deleted: 0 },
  });
  assert.deepEqual(appended, {
    sessions: { count: 1, deleted: 0 },
    steps: { count: 1, deleted: 0 },
    tool_calls: { count: 0, deleted: 0 },
  });
  assert.deepEqual(
    read(`select changed_at from sessions where session_id = '${B}'`),
    [{ changed_at: later.toISOString() }],
  );
  assert.deepEqual(
    read(
      `select step_id, message, timestamp from steps where session_id = '${B}' order by step_id`,
    ),
    [
      { step_id: 1, message: 'say hi', timestamp: at.toISOString() },
      { step_id: 2, message: 'hi', timestamp: at.toISOString() },
      { step_id: 3, message: 'and bye', timestamp: later.toISOString() },
    ],
  );
});

test('a transcript removed from the store keeps its sessions, steps and tool calls rows', async () => {
  await using dir = await new TemporaryFiles().directory('sessions-removed-');
  const at = new Date(Date.now() - dayMs);
  const later = new Date(at.getTime() + 60_000);
  await sessionWithToolCalls(dir.path, at, later);
  await headlessSession(dir.path, at);
  const { read, written } = copy(dir.path, dir.path);
  await written();
  const everything = () => ({
    sessions: read('select * from sessions order by session_id'),
    steps: read(stepsQuery),
    toolCalls: read(
      'select * from tool_calls order by session_id, trajectory_id, tool_call_id',
    ),
  });
  const before = everything();

  await rm(join(dir.path, 'projects', '-work'), { recursive: true });
  const counts = await written();

  assert.deepEqual(counts, {
    sessions: { count: 0, deleted: 0 },
    steps: { count: 0, deleted: 0 },
    tool_calls: { count: 0, deleted: 0 },
  });
  assert.deepEqual(everything(), before);
  assert.deepEqual(read('select distinct session_id from tool_calls'), [
    { session_id: D },
  ]);
});

test('a session that records no entrypoint loads with no headless, and its cwd comes from the first entry that names one', async () => {
  await using dir = await new TemporaryFiles().directory('sessions-info-');
  const at = new Date(Date.now() - dayMs);
  await transcript(
    dir.path,
    '-late',
    C,
    [
      typed(C, at, 'where am I', { entrypoint: undefined, cwd: undefined }),
      assistant(
        C,
        at,
        'msg-c1',
        { type: 'text', text: 'in /late' },
        { entrypoint: undefined, cwd: '/late' },
      ),
    ],
    at,
  );
  await headlessSession(dir.path, at);
  const { read, written } = copy(dir.path, dir.path);

  await written();

  assert.deepEqual(
    read('select session_id, cwd, headless from sessions order by session_id'),
    [
      { session_id: B, cwd: '/other', headless: 1 },
      { session_id: C, cwd: '/late', headless: null },
    ],
  );
});
