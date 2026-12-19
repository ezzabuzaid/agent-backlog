import { join } from 'node:path';

import { getBacklogDirectory } from '@agent-backlog/backlog-store';

// backlog-store keeps its file name private; a reader that must not migrate
// cannot ask BacklogRepository for it without opening the file.
export const backlogPath = join(getBacklogDirectory(), 'backlog.sqlite');
