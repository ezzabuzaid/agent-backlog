import assert from 'node:assert/strict';
import test from 'node:test';

import { standInClaude, startCaller } from '../src/testing/stand-in-claude.ts';

test('each judge asks Claude Code on the plan for its own model, at low effort and with its cap, and gets its grade', async () => {
  await using claude = await standInClaude(
    `return answer({ rationale: [ask.model, ask.effort, ask.maxTokens].join(' '), score: 1 });`,
  );

  // The judges read the environment of their process, so they get one of their own.
  await using caller = await startCaller(
    claude.env,
    `const { askJudges } = await import(${JSON.stringify(import.meta.resolve('../src/testing/ask-judges.ts'))});
    process.stderr.write(JSON.stringify(await askJudges()));`,
  );

  assert.deepEqual(JSON.parse(await caller.stderr()), {
    umbrelaHaiku: { rationale: 'claude-haiku-5-5 low 4096', score: 1 },
    sameWorkHaiku: { rationale: 'claude-haiku-5-5 low 4096', score: 1 },
    sameWorkSonnet: { rationale: 'claude-sonnet-5-6 low 4096', score: 1 },
    sameWorkOpus: { rationale: 'claude-opus-5-6 low 4096', score: 1 },
  });
  assert.equal(await caller.exitCode(), 0);
});
