import { RubricJudge } from '@capricious/assessor';
import type { Judge } from '@capricious/cli';

import { onClaudePlan } from './claude-plan.ts';

// The judge of the duplicates. Each known pair is a 1 that an agent or the owner
// recorded when closing a ticket, so the judge answers on that scale.
export default {
  prompt: new RubricJudge({
    template: `Someone is about to file a new ticket in a software backlog. You get the title of the new ticket and one ticket that a search found. Decide whether the ticket found makes the new one a duplicate.

Answer 1 when both are the same work: doing the ticket found would leave nothing of the new ticket to do, because it asks for the same change, reports the same problem, or covers it as a part.

Answer 0 when work would remain: the tickets share a subject, a file, a package or words, but ask for another change, or the ticket found covers only a part of the new one.

The title can be short. Read it as its author meant it, and answer 0 when the ticket found gives no sign that it is the same work.

New ticket: {query}

Ticket found: {passage}`,
    grades: [0, 1],
  }),
  ...onClaudePlan('claude-haiku-5-5'),
} satisfies Judge;
