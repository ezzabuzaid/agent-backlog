import { HumanGrades } from '@capricious/cli/collection';

import { hfDownload } from '../hf-download.ts';
import '../startup.ts';

// One private Hugging Face dataset repository over one shared corpus: the
// subsets search and similar (splits dev, test, fresh), duplicate (test,
// fresh), similar-synthetic and duplicate-synthetic (test).
// apps/eval/dataset builds it: build-collections.ts uploads a new snapshot;
// fresh-collections.ts and synthetic-collections.ts add splits and subsets;
// each prints its commit, and this file pins the commit it reads. Every file
// of the commit, so each collection reads one folder whose snapshot is the
// same for all.
export const dataset = await hfDownload(
  { type: 'dataset', name: 'ezzabuzaid/agent-backlog-search' },
  'fa8776b566c35e8dd624d96b5cab0aa60e77d358',
  ['*'],
);

// A person's or an agent's act gives each pair a 1. A judge's 2 or more counts
// as that 1: TREC DL's relevance level for UMBRELA's 0 to 3.
export const grades = new HumanGrades({
  relevance: 'binary',
  relevanceLevel: 2,
});
