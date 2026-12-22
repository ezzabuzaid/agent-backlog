import { silverBacklogCalls } from './backlog-calls.ts';
import { silverBacklogItems } from './backlog-items.ts';
import { silverCreatedItems } from './created-items.ts';
import { silverDuplicateNotes } from './duplicate-notes.ts';
import { silverDuplicatePairs } from './duplicate-pairs.ts';
import { silverLookupFacts } from './lookup-facts.ts';
import { silverLookups } from './lookups.ts';
import { silverQueryGroups } from './query-groups.ts';
import { silverSearchCalls } from './search-calls.ts';
import { silverSearches } from './searches.ts';
import type { Declaration } from './warehouse.ts';

// elt refreshes derived datasets in the order of the list, not from their
// inputs (elt #9248), so each comes after what it reads.
export const silver: readonly Declaration[] = [
  silverBacklogCalls,
  silverBacklogItems,
  silverCreatedItems,
  silverLookups,
  silverSearchCalls,
  silverSearches,
  silverQueryGroups,
  silverDuplicateNotes,
  silverDuplicatePairs,
  silverLookupFacts,
];
