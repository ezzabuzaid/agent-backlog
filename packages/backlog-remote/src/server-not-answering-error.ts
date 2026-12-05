/**
 * The backlog server at a URL did not answer: nothing listens there, or the
 * network did not reach it. A caller that set the URL gets this error, never
 * another backlog in its place.
 */
export class ServerNotAnsweringError extends Error {
  override readonly name = 'ServerNotAnsweringError';

  constructor(origin: string, options?: ErrorOptions) {
    super(`agent-backlog server at ${origin} does not answer`, options);
  }
}
