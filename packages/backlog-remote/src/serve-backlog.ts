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
class Answerers {
  readonly #backlog: Backlog;
  /** The object of each first segment that groups operations in a path. */
  readonly #groups: ReadonlyMap<string | undefined, object>;

  constructor(backlog: Backlog, search: ItemSearch, views: BacklogViews) {
    this.#backlog = backlog;
    this.#groups = new Map<string | undefined, object>([
      ['conditions', backlog.conditions],
      ['search', search],
      ['views', views],
    ]);
  }

  run(path: OperationPath, parameters: readonly unknown[]): unknown {
    const [group, name] = path.split('/');
    const target = this.#groups.get(group) ?? this.#backlog;
    const method: unknown = Reflect.get(target, name ?? group ?? '');
    if (typeof method !== 'function') {
      throw new TypeError(`The backlog has no operation ${path}.`);
    }
    return Reflect.apply(method, target, parameters);
  }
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
  const answerers = new Answerers(backlog, search, views);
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
        refuse(
          response,
          405,
          `${pathname} takes POST, not ${String(request.method)}.`,
        );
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
      const result: unknown = await answerers.run(path, parameters.data);
      answer(response, 200, { result });
    } catch (error) {
      answer(response, 500, { error: backlogErrors.encode(error) });
    }
  };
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
