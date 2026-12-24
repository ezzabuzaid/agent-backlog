import { Pipeline } from '@eltjs/elt';
import { SQLiteSyncHistory } from '@eltjs/elt-sqlite';
import { SemaphoreSlim } from '@zukhruf/async';

import agentBacklog from './bronze/agent-backlog.ts';
import codingAgentSessions from './bronze/coding-agent-sessions.ts';
import duplicatesAnswerTexts from './gold/duplicates/answer-texts.ts';
import duplicatesDataset from './gold/duplicates/duplicates.ts';
import searchDataset from './gold/search/search.ts';
import backlogItems from './silver/backlog-items.ts';
import backlogSearches from './silver/backlog-searches.ts';
import duplicateGroups from './silver/duplicate-groups.ts';
import duplicateNotes from './silver/duplicate-notes.ts';
import duplicatePairs from './silver/duplicate-pairs.ts';
import filedTickets from './silver/filed-tickets.ts';
import queryGroups from './silver/query-groups.ts';
import searches from './silver/searches.ts';
import sessions from './silver/sessions.ts';

export default new Pipeline({
  clock: globalThis,
  history: new SQLiteSyncHistory(),
  connections: [codingAgentSessions, agentBacklog],
  // elt refreshes derived datasets in the order of the list, not from their
  // inputs (elt #9248), so each comes after what it reads.
  derived: [
    backlogSearches,
    backlogItems,
    searches,
    queryGroups,
    duplicateNotes,
    duplicatePairs,
    duplicateGroups,
    sessions,
    filedTickets,
    searchDataset,
    duplicatesAnswerTexts,
    duplicatesDataset,
  ],
  admission: new SemaphoreSlim(1),
});
