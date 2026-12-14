import type { GradeScale } from '@capricious/assessor';
import { getHFHubCachePath } from '@huggingface/hub';
import { HfFileSystem } from '@zukhruf/fs/hugging-face';

import { settings } from '../startup.ts';

// One private Hugging Face dataset repository: the subsets search, similar
// (splits dev, test) and duplicate (split test) over one shared corpus.
// build/build-collections.ts uploads a new snapshot and prints its commit.
export const dataset = new HfFileSystem({
  repo: { type: 'dataset', name: 'ezzabuzaid/agent-backlog-search' },
  revision: '15b33b38f19c17e64b57449d682b11e2fc6f787a',
  cacheDir: getHFHubCachePath(),
  accessToken: settings.HF_TOKEN,
});

// A person's or an agent's act gives each pair a 1. A judge's 2 or more counts
// as that 1: TREC DL's relevance level for UMBRELA's 0 to 3.
export const scale: GradeScale = { relevance: 'binary', relevanceLevel: 2 };
