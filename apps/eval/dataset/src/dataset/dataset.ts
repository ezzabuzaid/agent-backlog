import { getHFHubCachePath } from '@huggingface/hub';
import { HfFileSystem } from '@zukhruf/fs/hugging-face';

import { settings } from '../startup.ts';

const DATASET = {
  type: 'dataset',
  name: 'ezzabuzaid/agent-backlog-search',
} as const;

export function datasetAt(revision: string): HfFileSystem {
  return new HfFileSystem({
    repo: DATASET,
    revision,
    cacheDir: getHFHubCachePath(),
    accessToken: settings.HF_TOKEN,
  });
}
