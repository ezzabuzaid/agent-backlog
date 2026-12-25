import { fileURLToPath } from 'node:url';

import type { Judge } from '@capricious/cli';
import { Route, WaitForEnd } from '@zukhruf/batch';

import { ClaudeCodeBatch } from './claude-code-batch.ts';
import sameWorkSonnet from './same-work-sonnet.ts';

// A second vote, since no person checks the first: Opus answers the question
// of same-work-sonnet.ts.
export default {
  ...sameWorkSonnet,
  sending: new WaitForEnd(
    new Route({
      api: new ClaudeCodeBatch({
        folder: fileURLToPath(
          new URL('../../output/judge-jobs/', import.meta.url),
        ),
      }),
      model: 'claude-opus-5-6',
      providerOptions: { anthropic: { effort: 'low' } },
    }),
  ),
} satisfies Judge;
