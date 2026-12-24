import { fileURLToPath } from 'node:url';

import { UmbrelaJudge } from '@capricious/assessor';
import type { Judge } from '@capricious/cli';
import { Route, WaitForEnd } from '@zukhruf/batch';

import { ClaudeCodeBatch } from './claude-code-batch.ts';

// The judge of the lookup evaluations, whose collections ship no grades. A
// judge run spends the usage limits of the Claude plans and needs Ezz's go each
// time (AGENTS.md).
export default {
  prompt: new UmbrelaJudge(),
  sending: new WaitForEnd(
    new Route({
      api: new ClaudeCodeBatch({
        folder: fileURLToPath(
          new URL('../../output/judge-jobs/', import.meta.url),
        ),
      }),
      model: 'claude-haiku-5-5',
      providerOptions: { anthropic: { effort: 'low' } },
    }),
  ),
  // `$.model.complete` takes no temperature and no seed.
  sampling: { kind: 'fixed' },
  // The reply is { "rationale": "…", "score": n }; the default would be the
  // model's 128,000.
  maxOutputTokens: 4096,
} satisfies Judge;
