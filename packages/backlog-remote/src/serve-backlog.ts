import type { IncomingMessage, ServerResponse } from 'node:http';
import { text } from 'node:stream/consumers';

import z from 'zod';

import type { Backlog, BacklogViews, ItemSearch } from '@agent-backlog/backlog';

import {
  OPERATIONS,
  type OperationPath,
  backlogErrors,
  isOperationPath,
} from './operations.ts';

const PREFIX = '/backlog/';

/** The objects whose methods answer the operations. */
interface Answerers {
  backlog: Backlog;
  search: ItemSearch;
  views: BacklogViews;
}

/**
 * A node:http request listener that answers each operation of `backlog`,
 * each search of `search` and each view of `views`: POST
 * /backlog/<operation> (a condition operation as
 * /backlog/conditions/<operation>, a search as /backlog/search/<search>, a
 * view as /backlog/views/<view>) with a JSON array of the arguments. It
 * answers `{ "result": value }`, with no `result` for an operation that gives
 * nothing, or `{ "error": encoded }` with the error that the operation threw,
 * encoded so that the client throws the same class with the same message.
 */
export function serveBacklog(
  backlog: Backlog,
  search: ItemSearch,
  views: BacklogViews,
): (request: IncomingMessage, response: ServerResponse) => Promise<void> {
  return async (request, response) => {
    try {
      const { pathname } = new URL(request.url ?? '/', 'http://backlog');
      const path = pathname.slice(PREFIX.length);
      if (!pathname.startsWith(PREFIX) || !isOperationPath(path)) {
        refuse(response, 404, `No backlog operation at ${pathname}.`);
        return;
      }
      if (request.method !== 'POST') {
        response.setHeader('Allow', 'POST');
        refuse(response, 405, `${pathname} takes POST, not ${request.method}.`);
        return;
      }
      const parameters = OPERATIONS[path].params.safeParse(
        readArguments(await text(request)),
      );
      if (!parameters.success) {
        refuse(
          response,
          400,
          `${pathname} takes a JSON array of its arguments: ${z.prettifyError(parameters.error)}`,
        );
        return;
      }
      const result: unknown = await run(
        { backlog, search, views },
        path,
        parameters.data,
      );
      answer(response, 200, { result });
    } catch (error) {
      answer(response, 500, { error: backlogErrors.encode(error) });
    }
  };
}

function run(
  answerers: Answerers,
  path: OperationPath,
  parameters: readonly unknown[],
): unknown {
  const [group, name] = path.split('/');
  const target = groupOf(group, answerers);
  const method: unknown = Reflect.get(target, name ?? group ?? '');
  if (typeof method !== 'function') {
    throw new TypeError(`The backlog has no operation ${path}.`);
  }
  return Reflect.apply(method, target, parameters);
}

/** The object that answers the operations of a path's first segment. */
function groupOf(
  group: string | undefined,
  { backlog, search, views }: Answerers,
): object {
  if (group === 'conditions') return backlog.conditions;
  if (group === 'search') return search;
  if (group === 'views') return views;
  return backlog;
}

/**
 * The arguments of a call. JSON carries an argument left out in the middle
 * of a call, such as the repository of `stats(undefined, sinceMs)`, as
 * `null`, so each `null` reads as left out again: no operation takes `null`
 * as an argument.
 */
function readArguments(body: string): unknown {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return undefined;
  }
  return Array.isArray(parsed)
    ? parsed.map((argument: unknown) => argument ?? undefined)
    : parsed;
}

function refuse(response: ServerResponse, status: number, message: string) {
  answer(response, status, {
    error: backlogErrors.encode(new TypeError(message)),
  });
}

function answer(
  response: ServerResponse,
  status: number,
  body: { result?: unknown; error?: unknown },
): void {
  response.statusCode = status;
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.end(JSON.stringify(body));
}
