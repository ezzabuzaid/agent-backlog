import z from 'zod';

import {
  BACKLOG_KINDS,
  BACKLOG_STATUSES,
  COMPLETED_INTO_KINDS,
  type ItemWithReadiness,
  type RepositorySummary,
  WORK_TYPES,
} from '@agent-backlog/backlog';

export interface BacklogResponse {
  items: ItemWithReadiness[];
  repositories: RepositorySummary[];
  databasePath: string;
}

// The item and the repository are a second copy of the schemas in
// packages/backlog-remote/src/operations.ts, which that package keeps private;
// the item here has its readiness and no conditions.
const backlogResponse: z.ZodType<BacklogResponse> = z.object({
  items: z.array(
    z.object({
      id: z.number().int(),
      repositoryId: z.number().int(),
      repositoryName: z.string(),
      gitCommonDirectory: z.string(),
      title: z.string(),
      description: z.string(),
      kind: z.enum(BACKLOG_KINDS),
      workType: z.enum(WORK_TYPES),
      status: z.enum(BACKLOG_STATUSES),
      source: z.string().nullable(),
      createdAtMs: z.number(),
      updatedAtMs: z.number(),
      completedAtMs: z.number().nullable(),
      completedInto: z
        .object({
          kind: z.enum(COMPLETED_INTO_KINDS),
          itemId: z.number().int(),
          itemTitle: z.string(),
        })
        .nullish()
        .transform((into) => into ?? undefined),
      readiness: z.enum(['ready', 'waiting', 'unknown', 'done']),
    }),
  ),
  repositories: z.array(
    z.object({
      id: z.number().int(),
      name: z.string(),
      gitCommonDirectory: z.string(),
      createdAtMs: z.number(),
      lastSeenAtMs: z.number(),
      totalCount: z.number(),
      openCount: z.number(),
      doneCount: z.number(),
      openDefectCount: z.number(),
      lastItemUpdateMs: z.number().nullable(),
    }),
  ),
  databasePath: z.string(),
});

export async function fetchBacklog(): Promise<BacklogResponse> {
  const response = await fetch('/api/backlog');

  if (!response.ok) {
    throw new Error(`Could not load the backlog (${response.status}).`);
  }

  return backlogResponse.parse(await response.json());
}
