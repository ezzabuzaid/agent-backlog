import { Pipeline } from '@eltjs/elt';
import { SQLiteSyncHistory } from '@eltjs/elt-sqlite';
import { SemaphoreSlim } from '@zukhruf/async';

import agentBacklog from './bronze/agent-backlog.ts';
import codingAgentSessions from './bronze/coding-agent-sessions.ts';
import duplicatesAnswerTexts from './gold/duplicates/answer-texts.ts';
import duplicatesAnswers from './gold/duplicates/answers.ts';
import duplicatesDataset from './gold/duplicates/duplicates.ts';
import searchDataset from './gold/search/search.ts';
import backlogCalls from './silver/backlog-calls.ts';
import backlogItems from './silver/backlog-items.ts';
import createdItems from './silver/created-items.ts';
import duplicateGroups from './silver/duplicate-groups.ts';
import duplicateNotes from './silver/duplicate-notes.ts';
import duplicatePairs from './silver/duplicate-pairs.ts';
import lookupFacts from './silver/lookup-facts.ts';
import lookups from './silver/lookups.ts';
import queryGroups from './silver/query-groups.ts';
import searchCalls from './silver/search-calls.ts';
import searches from './silver/searches.ts';
import sessions from './silver/sessions.ts';

export default new Pipeline({
  clock: globalThis,
  history: new SQLiteSyncHistory(),
  connections: [codingAgentSessions, agentBacklog],
  // elt refreshes derived datasets in the order of the list, not from their
  // inputs (elt #9248), so each comes after what it reads.
  derived: [
    backlogCalls,
    backlogItems,
    createdItems,
    lookups,
    searchCalls,
    searches,
    queryGroups,
    duplicateNotes,
    duplicatePairs,
    duplicateGroups,
    lookupFacts,
    sessions,
    searchDataset,
    duplicatesAnswers,
    duplicatesAnswerTexts,
    duplicatesDataset,
  ],
  admission: new SemaphoreSlim(1),
});
