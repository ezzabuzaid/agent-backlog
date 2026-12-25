import { fileURLToPath } from 'node:url';

import { RubricJudge } from '@capricious/assessor';
import type { Judge } from '@capricious/cli';
import { Route, WaitForEnd } from '@zukhruf/batch';

import { ClaudeCodeBatch } from './claude-code-batch.ts';

// Asks whether two tickets, each as it was filed, are duplicates. A judge run
// spends the usage limits of the Claude plans and needs Ezz's go each time
// (AGENTS.md).
export default {
  prompt: new RubricJudge({
    template: `You see two tickets of software backlogs, each as it was filed, with its repository. Ticket A is about to be filed. Ticket B exists. Decide whether they are duplicates.

Answer 1 when one of these is true:
(a) both report the same problem;
(b) both ask for the same change in the same place;
(c) they are symptom and cause, or two symptoms, of one fault that one fix ends;
(d) B asks for all of A as one of its own tasks.

Answer 0 in every other case. So answer 0 when they only share a subject, a file, a package, a plan or words; when B covers only a part of A; when B names A's request only as one option; and when they are in two repositories and the texts do not show one shared place that a single change would fix.

These are no reason for 0: another wording, example, file or test of the same fault; another guess at the cause; another remedy, even the opposite one.

Judge only by what the two texts say. When they do not show it, answer 0. A text can be a title alone.

Begin your reason with the letter of the rule that decided, or with "none".

Ticket A: {query}

Ticket B: {passage}`,
    grades: [0, 1],
  }),
  sending: new WaitForEnd(
    new Route({
      api: new ClaudeCodeBatch({
        folder: fileURLToPath(
          new URL('../../output/judge-jobs/', import.meta.url),
        ),
      }),
      model: 'claude-sonnet-5-6',
      providerOptions: { anthropic: { effort: 'low' } },
    }),
  ),
  // `$.model.complete` takes no temperature and no seed.
  sampling: { kind: 'fixed' },
  // The reply is { "rationale": "…", "score": n }.
  maxOutputTokens: 4096,
} satisfies Judge;
