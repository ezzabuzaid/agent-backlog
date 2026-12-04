import type { IncomingMessage, ServerResponse } from 'node:http';
import { text } from 'node:stream/consumers';

import z from 'zod';

import type { Backlog } from '@agent-backlog/backlog';

import {
  OPERATIONS,
  type OperationPath,
  backlogErrors,
  isOperationPath,
} from './operations.ts';

const PREFIX = '/backlog/';

/**
 * A node:http request listener that answers each operation of `backlog`:
 * POST /backlog/<operation> (a condition operation as
 * /backlog/conditions/<operation>) with a JSON array of the arguments. It
 * answers `{ "result": value }`, with no `result` for an operation that gives
 * nothing, or `{ "error": encoded }` with the error that the operation threw,
 * encoded so that the client throws the same class with the same message.
 */
export function serveBacklog(
  backlog: Backlog,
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
      const result: unknown = await run(backlog, path, parameters.data);
      answer(response, 200, { result });
    } catch (error) {
      answer(response, 500, { error: backlogErrors.encode(error) });
    }
  };
}

function run(
  backlog: Backlog,
  path: OperationPath,
  parameters: readonly unknown[],
): unknown {
  const [first, second] = path.split('/');
  const target = second === undefined ? backlog : backlog.conditions;
  const method: unknown = Reflect.get(target, second ?? first ?? '');
  if (typeof method !== 'function') {
    throw new TypeError(`The backlog has no operation ${path}.`);
  }
  return Reflect.apply(method, target, parameters);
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
