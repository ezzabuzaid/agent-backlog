/**
 * `items list --similar` searched by meaning, but some items have no vector yet, so
 * those were reachable by words only. The shape of a package warning: a name
 * and a code (zukhruf root ADR 0010); no failure causes it.
 */
export class MissingVectorsWarning extends Error {
  override readonly name = 'MissingVectorsWarning';
  readonly code = 'AGENT_BACKLOG_SIMILAR_MISSING_VECTORS';

  constructor(missing: number) {
    super(
      `${missing} items have no vector yet, so they were found by words only.`,
    );
  }
}
