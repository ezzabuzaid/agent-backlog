import { DerivedDatasetError } from '@eltjs/elt';
import { SQLITE_BUSY, sqliteResultCode } from '@zukhruf/sqlite-open';

/**
 * The search index stayed taken: the pass of another session held it for
 * longer than the limit, or another process kept its file locked for longer
 * than SQLite waits.
 */
export class SearchIndexBusyError extends Error {
  override readonly name = 'SearchIndexBusyError';

  constructor(busy: number | { readonly cause: unknown }) {
    super(
      typeof busy === 'number'
        ? `Another agent-backlog pass held the search index (~/.agent-backlog/search.locks) for over ${busy / 1000} s, as a first build of the index does. Search again when it ends.`
        : 'Another process kept the search index (~/.agent-backlog/search.sqlite) locked for too long. Search again when it ends.',
      typeof busy === 'number' ? undefined : busy,
    );
  }

  /** The busy error of a failure that a lock on the search file caused, else undefined. */
  static from(error: unknown): SearchIndexBusyError | undefined {
    // The derived datasets read and write only the search file, so a busy file
    // under one is this file. Under a PipelineError it can be the backlog's.
    let failure = error;
    while (failure instanceof DerivedDatasetError) failure = failure.cause;
    return sqliteResultCode(failure)?.code === SQLITE_BUSY
      ? new SearchIndexBusyError({ cause: error })
      : undefined;
  }
}
