import { mkdirSync, writeFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  type BatchProgress,
  ProviderBatch,
  Route,
  WaitForEnd,
} from '@zukhruf/batch';
import { Output } from 'ai';
import { z } from 'zod';

import { ClaudeCodeBatch } from '../judges/claude-code-batch.ts';

/** A `ClaudeCodeBatch` whose status two callers ask for at the same time. */
export class TwoCallers extends ClaudeCodeBatch {
  override async doGetBatchStatus(
    operation: Parameters<ClaudeCodeBatch['doGetBatchStatus']>[0],
  ) {
    const [status] = await Promise.all([
      super.doGetBatchStatus(operation),
      super.doGetBatchStatus(operation),
    ]);
    return status;
  }
}

/**
 * Sends requests as `capricious judge` does, through `ProviderBatch`, to an
 * `Api` in `folder` whose host is the program `host`. The record of its login
 * says that paid extra usage is off.
 */
export function judgeBatch(
  folder: string,
  host: readonly [string, ...string[]],
  progress: (progress: BatchProgress) => void = () => undefined,
  Api = ClaudeCodeBatch,
) {
  const login = join(folder, 'login');
  mkdirSync(login);
  writeFileSync(
    join(login, '.claude.json'),
    '{"oauthAccount":{"hasExtraUsageEnabled":false}}',
  );
  const batch = new ProviderBatch({
    sending: new WaitForEnd(
      new Route({
        api: new Api({
          folder: join(folder, 'jobs'),
          host,
          env: { ...process.env, CLAUDE_CONFIG_DIR: login },
        }),
        model: 'claude-haiku-5-5',
        providerOptions: { anthropic: { effort: 'low' } },
      }),
    ),
    reference: join(folder, 'judge.batch.json'),
    interval: 20,
    clock: globalThis,
    progress,
  });
  return (
    requests: readonly {
      readonly id: string;
      readonly prompt: string;
      readonly temperature?: number;
    }[],
  ) =>
    Array.fromAsync(
      batch.send({
        requests: requests.map((request) => ({
          type: 'text',
          maxOutputTokens: 4096,
          ...request,
        })),
        output: Output.object({
          schema: z.object({ rationale: z.string(), score: z.literal([0, 1]) }),
        }),
        signal: undefined,
      }),
    );
}

/**
 * A stand-in for Claude Code with the mod: `body` runs for each request with no
 * row yet, and `reply(text)` or `write(row)` writes its row as the mod does. It
 * notes each start of its own and each request it finished in `asked.txt`.
 */
export async function standInHost(folder: string, body: string) {
  const path = join(folder, 'host.mjs');
  const asked = JSON.stringify(join(folder, 'asked.txt'));
  await writeFile(
    path,
    `import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
appendFileSync(${asked}, 'host\\n');
const job = process.env.EVAL_JUDGE_JOB;
const usage = { input_tokens: 346, output_tokens: 79, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
const lines = readFileSync(job + '/requests.jsonl', 'utf8').split('\\n').slice(0, -1);
for (const [index, line] of lines.entries()) {
  const row = job + '/rows/' + index;
  if (existsSync(row + '.json')) continue;
  const { id, ask } = JSON.parse(line);
  const write = (value) => {
    writeFileSync(row + '.part', JSON.stringify(value));
    renameSync(row + '.part', row + '.json');
  };
  const reply = (text) =>
    write({ isAnswered: true, text, usage, model: 'claude-haiku-5-5', isSchemaApplied: true });
  ${body}
  appendFileSync(${asked}, id + '\\n');
}
`,
  );
  return [process.execPath, path] as const;
}
