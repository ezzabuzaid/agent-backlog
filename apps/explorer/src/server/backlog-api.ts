import type { IncomingMessage, ServerResponse } from 'node:http';

import type { ViteDevServer } from 'vite';

import { type ItemWithReadiness, readinessOf } from '@agent-backlog/backlog';
import {
  BacklogRepository,
  getBacklogDirectory,
} from '@agent-backlog/backlog-store';
import { resolveCurrentGitRepository } from '@agent-backlog/git-repository';
import { ConditionEvaluator } from '@agent-backlog/readiness';

export function serveBacklogApi(server: ViteDevServer): void {
  const repository = new BacklogRepository(getBacklogDirectory());
  repository.registerRepository(
    resolveCurrentGitRepository(import.meta.dirname),
  );
  registerBacklogApi(server, repository);
}

function registerBacklogApi(
  server: ViteDevServer,
  repository: BacklogRepository,
): void {
  server.httpServer?.once('close', () => repository.close());
  server.middlewares.use(
    (request: IncomingMessage, response: ServerResponse, next) => {
      const url = new URL(request.url ?? '/', 'http://agent-backlog.local');

      if (url.pathname !== '/api/backlog') {
        next();
        return;
      }

      if (request.method !== 'GET') {
        writeJson(response, 405, { error: 'Method not allowed.' });
        return;
      }

      void listItems(repository).then(
        (items) =>
          writeJson(response, 200, {
            items,
            repositories: repository.listRepositories(),
            databasePath: repository.databasePath,
          }),
        next,
      );
    },
  );
}

/**
 * The UI only reads: it shows the last stored npm and Git results and runs
 * no check itself.
 */
async function listItems(
  repository: BacklogRepository,
): Promise<ItemWithReadiness[]> {
  const items = repository.list();
  const conditions = await new ConditionEvaluator(repository.conditions, {
    refresh: false,
  }).evaluate();
  return items.map((item) => ({
    ...item,
    readiness: readinessOf(item, conditions.get(item.id) ?? []),
  }));
}

function writeJson(
  response: ServerResponse,
  statusCode: number,
  value: unknown,
): void {
  response.statusCode = statusCode;
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.end(JSON.stringify(value));
}
