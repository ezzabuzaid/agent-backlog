import { createHash, randomUUID } from 'node:crypto';
import { rename, rm } from 'node:fs/promises';
import type { DatabaseSync } from 'node:sqlite';

import type { Topics } from '@capricious/collections';
import { MissingError, RollbackJournal, open } from '@zukhruf/sqlite-open';

import { indexCollection } from './collection-index.ts';

// The FTS5 table of two columns, title and body, of each window.
const FIELDED = 'backlog_fielded_fts';
// The digest of the passages the file was copied from, and of the build rule.
const SOURCE = 'fielded_source';
// Bump when the way the table is built changes, so the file is built again.
// 2: the body of an item's first window no longer holds the title.
const BUILD = 2;

/**
 * The windowed index (1,024 of the embedder's tokens, 128 shared) with a
 * second FTS5 table whose columns are the item's title and the window's text,
 * so a match can weigh the title apart with the column weights of its hits
 * (`weights: [title, 1]`, @zukhruf/retrieval ADR 0035). elt
 * owns the windowed index and may build it again, so this is a file of the
 * eval's own beside it, named after it: a copy of the windowed index whole
 * (`VACUUM INTO`), whose passages stay the ones the retrievers read, plus the
 * new table, whose rowid is the passage's. elt's first window of an item
 * is its title, then a newline and the description; the body drops the
 * title and that newline (an item with no description has an empty body), so title
 * and body are two clean fields and a title weight of 1 weighs both alike.
 * It is built again when the digest of the windowed index's passages (their
 * ordered id and text) or the build rule changes; the snapshot is in both
 * names. The retrievers read it until the scope ends.
 */
export async function fieldedIndex(
  collection: Topics,
  scope: AsyncDisposableStack,
  snapshot: string,
) {
  const windowed = await indexCollection(collection, scope, snapshot, {
    chunking: { maxTokens: 1024, overlapTokens: 128 },
  });
  const source = windowed.database.location();
  if (source === null) throw new Error('The windowed index has no file.');
  const path = source.replace(/\.sqlite$/, '.fielded.sqlite');
  const { passages } = windowed.contract;
  const digest = passageDigest(windowed.database, passages);
  let database = current(path, digest);
  if (database === undefined) {
    await build(
      windowed.database,
      passages,
      path,
      windowed.passageCount,
      digest,
    );
    database = current(path, digest);
    if (database === undefined)
      throw new Error(`The fielded index ${path} was not built.`);
  }
  const opened = database;
  scope.defer(() => opened.close());
  return { database: opened, passages, index: FIELDED };
}

/** sha256 of the build rule and each passage's id and text, in id order. */
function passageDigest(windowed: DatabaseSync, passages: string) {
  const hash = createHash('sha256').update(`build ${BUILD}\n`);
  const rows = windowed
    .prepare(`SELECT "rowid", "text" FROM "${passages}" ORDER BY "rowid"`)
    .iterate();
  for (const row of rows)
    hash.update(`${String(row['rowid'])}\0${String(row['text'])}\0`);
  return hash.digest('hex');
}

/** The fielded index at `path` when it was built with `digest`, else undefined. */
function current(path: string, digest: string) {
  let database;
  try {
    // The fielded systems build a SqliteKeywordIndex on this connection, which
    // loads @zukhruf/retrieval's native scoring, so it must allow extensions.
    database = open(path, { readOnly: true, allowExtension: true });
  } catch (error) {
    if (error instanceof MissingError) return undefined;
    throw error;
  }
  // `*`: a file of an older build rule has no "digest" column, so no match.
  const copied = database.prepare(`SELECT * FROM "${SOURCE}"`).get()?.[
    'digest'
  ];
  if (copied === digest) return database;
  database.close();
  return undefined;
}

/**
 * Writes the fielded index to a file of its own (a random name, so builds on
 * worker threads of one process never share it) and renames it to `path`, so
 * a reader never sees half of one. Two builds at once each rename a whole
 * file; the last rename wins, and both hold the same table.
 */
async function build(
  windowed: DatabaseSync,
  passages: string,
  path: string,
  passageCount: number,
  digest: string,
) {
  const building = `${path}.${randomUUID()}.building`;
  try {
    await rm(building, { force: true });
    windowed.prepare('VACUUM INTO ?').run(building);
    {
      using database = open(building, { journal: new RollbackJournal() });
      database.exec(`
        CREATE VIRTUAL TABLE "${FIELDED}" USING fts5("title", "body");
        CREATE TABLE "${SOURCE}" ("digest" TEXT NOT NULL) STRICT;
      `);
      // elt's first window (seq 0) is the item's title, then a newline and
      // the description when the item has one.
      const untitled = database
        .prepare(
          `SELECT count(*) AS "count" FROM "${passages}" AS p
           JOIN "items" AS i ON i."id" = p."source"
           WHERE p."seq" = 0
             AND p."text" != i."title"
             AND substr(p."text", 1, length(i."title") + 1) != i."title" || char(10)`,
        )
        .get()?.['count'];
      if (untitled !== 0)
        throw new Error(
          `${String(untitled)} first windows are neither their item's title nor start with it and a newline; elt's window layout changed.`,
        );
      database.exec(`
        INSERT INTO "${FIELDED}" ("rowid", "title", "body")
          SELECT p."rowid", i."title",
            CASE WHEN p."seq" = 0
              THEN substr(p."text", length(i."title") + 2)
              ELSE p."text" END
          FROM "${passages}" AS p JOIN "items" AS i ON i."id" = p."source";
      `);
      database.prepare(`INSERT INTO "${SOURCE}" VALUES (?)`).run(digest);
      const indexed = database
        .prepare(`SELECT count(*) AS "count" FROM "${FIELDED}"`)
        .get()?.['count'];
      if (indexed !== passageCount)
        throw new Error(
          `The fielded index holds ${String(indexed)} of ${passageCount} passages.`,
        );
    }
    await rename(building, path);
  } finally {
    await rm(building, { force: true });
  }
}
