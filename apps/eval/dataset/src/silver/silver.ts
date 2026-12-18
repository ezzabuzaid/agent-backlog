import { silverBacklogCalls } from './backlog-calls.ts';
import { silverLookups } from './lookups.ts';
import type { Declaration } from './warehouse.ts';

// elt refreshes derived datasets in the order of the list, not from their
// inputs (elt #9248), so each comes after what it reads.
export const silver: readonly Declaration[] = [
  silverBacklogCalls,
  silverLookups,
];
