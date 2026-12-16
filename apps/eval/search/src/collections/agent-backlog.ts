import type { GradeScale } from '@capricious/assessor';
import { getHFHubCachePath } from '@huggingface/hub';
import { HfFileSystem } from '@zukhruf/fs/hugging-face';

import { settings } from '../startup.ts';

// One private Hugging Face dataset repository over one shared corpus: the
// subsets search and similar (splits dev, test, fresh), duplicate (test,
// fresh), similar-synthetic and duplicate-synthetic (test).
// apps/eval/dataset builds it: build-collections.ts uploads a new snapshot;
// fresh-collections.ts and synthetic-collections.ts add splits and subsets;
// each prints its commit, and this file pins the commit it reads.
export const dataset = new HfFileSystem({
  repo: { type: 'dataset', name: 'ezzabuzaid/agent-backlog-search' },
  revision: 'fa8776b566c35e8dd624d96b5cab0aa60e77d358',
  cacheDir: getHFHubCachePath(),
  accessToken: settings.HF_TOKEN,
});

// A person's or an agent's act gives each pair a 1. A judge's 2 or more counts
// as that 1: TREC DL's relevance level for UMBRELA's 0 to 3.
export const scale: GradeScale = { relevance: 'binary', relevanceLevel: 2 };
