import type {
  ItemWithReadiness,
  RepositorySummary,
} from '@agent-backlog/backlog';

export interface BacklogResponse {
  items: ItemWithReadiness[];
  repositories: RepositorySummary[];
  databasePath: string;
}

export async function fetchBacklog(): Promise<BacklogResponse> {
  const response = await fetch('/api/backlog');

  if (!response.ok) {
    throw new Error(`Could not load the backlog (${response.status}).`);
  }

  return response.json();
}
