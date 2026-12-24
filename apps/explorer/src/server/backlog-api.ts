import type { IncomingMessage, ServerResponse } from 'node:http';

import type { ViteDevServer } from 'vite';

import {
  type Backlog,
  ConditionedItem,
  type ItemWithReadiness,
} from '@agent-backlog/backlog';
import { RemoteBacklog } from '@agent-backlog/backlog-remote';
import {
  BacklogRepository,
  getBacklogDirectory,
} from '@agent-backlog/backlog-store';
import { resolveCurrentGitRepository } from '@agent-backlog/git-repository';
import { ConditionEvaluator } from '@agent-backlog/readiness';

import '../startup.ts';

/**
 * Serves /api/backlog from the server of AGENT_BACKLOG_URL when it is set,
 * else from the database of this machine, as the CLI does.
 */
export async function serveBacklogApi(server: ViteDevServer): Promise<void> {
  const repository = openBacklog(server);
  await repository.registerRepository(
    resolveCurrentGitRepository(import.meta.dirname),
  );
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

      void readBacklog(repository).then(
        (body) => writeJson(response, 200, body),
        next,
      );
    },
  );
}

function openBacklog(server: ViteDevServer): Backlog {
  if (process.env.AGENT_BACKLOG_URL !== undefined) {
    return new RemoteBacklog(process.env.AGENT_BACKLOG_URL);
  }
  const store = new BacklogRepository(getBacklogDirectory());
  server.httpServer?.once('close', () => store.close());
  return store;
}

async function readBacklog(repository: Backlog) {
  const [items, repositories, diagnostics] = await Promise.all([
    listItems(repository),
    repository.listRepositories(),
    repository.diagnose(),
  ]);
  return { items, repositories, databasePath: diagnostics.databasePath };
}

/**
 * The UI only reads: it shows the last stored npm and Git results and runs
 * no check itself.
 */
async function listItems(repository: Backlog): Promise<ItemWithReadiness[]> {
  const items = await repository.list();
  const conditions = await new ConditionEvaluator(repository.conditions, {
    refresh: false,
  }).evaluate();
  return items.map((item) => ({
    ...item,
    readiness: new ConditionedItem(item, conditions.get(item.id) ?? [])
      .readiness,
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
