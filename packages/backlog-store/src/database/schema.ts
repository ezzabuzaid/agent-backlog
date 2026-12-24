export const SCHEMA_VERSION = 11;

export const REPOSITORIES_SQL = `
  CREATE TABLE repositories (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL CHECK (length(trim(name)) > 0),
    git_common_directory TEXT NOT NULL UNIQUE
      CHECK (length(trim(git_common_directory)) > 0),
    created_at_ms INTEGER NOT NULL DEFAULT (
      CAST(unixepoch('subsec') * 1000 AS INTEGER)
    ),
    last_seen_at_ms INTEGER NOT NULL DEFAULT (
      CAST(unixepoch('subsec') * 1000 AS INTEGER)
    )
  ) STRICT;

  CREATE INDEX repositories_last_seen_idx
  ON repositories (last_seen_at_ms DESC);
`;

/**
 * AUTOINCREMENT never gives an id again, also after its item is deleted
 * (sqlite.org/autoinc.html), so an id names one item for ever: a tombstone, a
 * session event or an id that an agent wrote down never names a later item
 * (#322).
 */
export const BACKLOG_ITEMS_SQL = `
  CREATE TABLE backlog_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    repository_id INTEGER NOT NULL
      REFERENCES repositories(id)
      ON DELETE RESTRICT,
    title TEXT NOT NULL CHECK (length(trim(title)) > 0),
    description TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL
      CHECK (kind IN ('feature', 'defect', 'risk', 'debt')),
    work_type TEXT NOT NULL
      CHECK (work_type IN ('business', 'internal', 'change', 'unplanned')),
    source TEXT,
    created_at_ms INTEGER NOT NULL DEFAULT (
      CAST(unixepoch('subsec') * 1000 AS INTEGER)
    ),
    updated_at_ms INTEGER NOT NULL DEFAULT (
      CAST(unixepoch('subsec') * 1000 AS INTEGER)
    ),
    completed_at_ms INTEGER,
    status TEXT GENERATED ALWAYS AS (
      CASE
        WHEN completed_at_ms IS NULL THEN 'open'
        ELSE 'done'
      END
    ) STORED,
    version INTEGER NOT NULL DEFAULT 0
  ) STRICT;

  CREATE INDEX backlog_items_repository_status_idx
  ON backlog_items (repository_id, status, updated_at_ms DESC);

  CREATE INDEX backlog_items_repository_kind_idx
  ON backlog_items (repository_id, kind, status);

  CREATE INDEX backlog_items_repository_work_type_idx
  ON backlog_items (repository_id, work_type, status);

  CREATE INDEX backlog_items_global_status_idx
  ON backlog_items (status, updated_at_ms DESC);

  CREATE INDEX backlog_items_version_idx ON backlog_items (version);
`;

export const BACKLOG_VIEWS_SQL = `
  CREATE VIEW backlog AS
  SELECT
    items.id,
    repositories.id AS repository_id,
    repositories.name AS repository_name,
    repositories.git_common_directory,
    items.title,
    items.description,
    items.kind,
    items.work_type,
    items.status,
    items.source,
    items.created_at_ms,
    items.updated_at_ms,
    items.completed_at_ms
  FROM backlog_items AS items
  JOIN repositories
    ON repositories.id = items.repository_id;

  CREATE VIEW repository_backlog_summary AS
  SELECT
    repositories.id,
    repositories.name,
    repositories.git_common_directory,
    repositories.created_at_ms,
    repositories.last_seen_at_ms,
    COUNT(backlog_items.id) AS total_count,
    COUNT(backlog_items.id) FILTER (
      WHERE backlog_items.status = 'open'
    ) AS open_count,
    COUNT(backlog_items.id) FILTER (
      WHERE backlog_items.status = 'done'
    ) AS done_count,
    COUNT(backlog_items.id) FILTER (
      WHERE backlog_items.kind = 'defect'
        AND backlog_items.status = 'open'
    ) AS open_defect_count,
    MAX(backlog_items.updated_at_ms) AS last_item_update_ms
  FROM repositories
  LEFT JOIN backlog_items
    ON backlog_items.repository_id = repositories.id
  GROUP BY repositories.id;
`;

/**
 * Each write of an item takes the next value of one counter, in the write's
 * own transaction, and a delete leaves a tombstone at its version, so a reader
 * that saved version v reads every change after it with `version > v`.
 * SQLite runs one write transaction at a time (sqlite.org/lockingv3.html), so
 * versions rise in commit order and a reader that sees v sees every version
 * below it. `updated_at_ms` cannot be the version: it is a wall clock, and a
 * clock set back gives a later write a smaller value that a cursor never
 * reads. The counter starts at the greatest id, because an existing file gives
 * each of its items its id as its version.
 */
export const BACKLOG_VERSION_SQL = `
  CREATE TABLE backlog_version (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    value INTEGER NOT NULL
  ) STRICT;

  INSERT INTO backlog_version (id, value)
  SELECT 1, coalesce(max(id), 0) FROM backlog_items;

  CREATE TABLE backlog_item_tombstones (
    item_id INTEGER PRIMARY KEY,
    version INTEGER NOT NULL
  ) STRICT;

  CREATE INDEX backlog_item_tombstones_version_idx
  ON backlog_item_tombstones (version);
`;

const BACKLOG_VERSION_TRIGGERS_SQL = `
  CREATE TRIGGER backlog_items_version_insert
  AFTER INSERT ON backlog_items
  BEGIN
    UPDATE backlog_version SET value = value + 1 WHERE id = 1;
    UPDATE backlog_items
    SET version = (SELECT value FROM backlog_version WHERE id = 1)
    WHERE id = NEW.id;
  END;

  CREATE TRIGGER backlog_items_version_delete
  AFTER DELETE ON backlog_items
  BEGIN
    UPDATE backlog_version SET value = value + 1 WHERE id = 1;
    INSERT INTO backlog_item_tombstones (item_id, version)
    VALUES (OLD.id, (SELECT value FROM backlog_version WHERE id = 1));
  END;
`;

// Every column that a reader of the changes reads, so a status change takes a
// new version too.
export const BACKLOG_TOUCH_TRIGGER_SQL = `
  CREATE TRIGGER backlog_items_touch
  AFTER UPDATE OF
    repository_id,
    title,
    description,
    kind,
    work_type,
    source,
    completed_at_ms
  ON backlog_items
  FOR EACH ROW
  BEGIN
    UPDATE backlog_version SET value = value + 1 WHERE id = 1;
    UPDATE backlog_items
    SET
      updated_at_ms = CAST(unixepoch('subsec') * 1000 AS INTEGER),
      version = (SELECT value FROM backlog_version WHERE id = 1)
    WHERE id = NEW.id;
  END;
`;

const NOW_MS = `CAST(unixepoch('subsec') * 1000 AS INTEGER)`;
const CHECK_STATE = `state TEXT NOT NULL CHECK (state IN ('met', 'not-met', 'unknown'))`;

/**
 * A table of one condition kind (ADR 0001) whose row shares its id with its
 * row in `conditions` (ADR 0002). The foreign key takes the item and the kind
 * too, so the row cannot name another item than its condition, and a kind
 * table cannot hold a condition of another kind.
 */
function kindTable(table: string, kind: string, columns: string): string {
  return `
  CREATE TABLE ${table} (
    id INTEGER PRIMARY KEY,
    item_id INTEGER NOT NULL,
    kind TEXT GENERATED ALWAYS AS ('${kind}') VIRTUAL,
    ${columns},
    FOREIGN KEY (id, item_id, kind)
      REFERENCES conditions (id, item_id, kind)
      ON DELETE CASCADE
  ) STRICT;`;
}

const READINESS_SQL = `
  CREATE TABLE conditions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id INTEGER NOT NULL
      REFERENCES backlog_items(id)
      ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (
      kind IN ('blocked-by', 'published', 'clean', 'until', 'decision')
    ),
    created_at_ms INTEGER NOT NULL DEFAULT (${NOW_MS}),
    UNIQUE (id, item_id, kind)
  ) STRICT;

  CREATE INDEX conditions_item_idx ON conditions (item_id);

  ${kindTable(
    'blocked_by_conditions',
    'blocked-by',
    `blocking_item_id INTEGER NOT NULL
      REFERENCES backlog_items(id)
      ON DELETE RESTRICT,
    UNIQUE (item_id, blocking_item_id),
    CHECK (item_id <> blocking_item_id)`,
  )}

  CREATE INDEX blocked_by_conditions_blocking_idx
  ON blocked_by_conditions (blocking_item_id);

  ${kindTable(
    'published_conditions',
    'published',
    `package_name TEXT NOT NULL CHECK (length(trim(package_name)) > 0),
    version_range TEXT NOT NULL CHECK (length(trim(version_range)) > 0),
    UNIQUE (item_id, package_name, version_range)`,
  )}

  CREATE TABLE published_checks (
    condition_id INTEGER PRIMARY KEY
      REFERENCES published_conditions(id)
      ON DELETE CASCADE,
    ${CHECK_STATE},
    detail TEXT NOT NULL,
    checked_at_ms INTEGER NOT NULL DEFAULT (${NOW_MS})
  ) STRICT;

  ${kindTable(
    'clean_conditions',
    'clean',
    `repository_id INTEGER NOT NULL
      REFERENCES repositories(id)
      ON DELETE RESTRICT,
    glob TEXT NOT NULL CHECK (length(trim(glob)) > 0),
    UNIQUE (item_id, repository_id, glob)`,
  )}

  CREATE TABLE clean_checks (
    condition_id INTEGER PRIMARY KEY
      REFERENCES clean_conditions(id)
      ON DELETE CASCADE,
    ${CHECK_STATE},
    detail TEXT NOT NULL,
    checked_at_ms INTEGER NOT NULL DEFAULT (${NOW_MS})
  ) STRICT;

  ${kindTable(
    'until_conditions',
    'until',
    `text TEXT NOT NULL CHECK (length(trim(text)) > 0)`,
  )}

  CREATE TABLE until_met (
    condition_id INTEGER PRIMARY KEY
      REFERENCES until_conditions(id)
      ON DELETE CASCADE,
    note TEXT NOT NULL CHECK (length(trim(note)) > 0),
    met_at_ms INTEGER NOT NULL DEFAULT (${NOW_MS})
  ) STRICT;

  ${kindTable(
    'decision_conditions',
    'decision',
    `question TEXT NOT NULL CHECK (length(trim(question)) > 0)`,
  )}

  CREATE TABLE decision_answers (
    condition_id INTEGER PRIMARY KEY
      REFERENCES decision_conditions(id)
      ON DELETE CASCADE,
    answer TEXT NOT NULL CHECK (length(trim(answer)) > 0),
    answered_at_ms INTEGER NOT NULL DEFAULT (${NOW_MS})
  ) STRICT;

  CREATE INDEX clean_conditions_repository_idx ON clean_conditions (repository_id);
  CREATE INDEX until_conditions_item_idx ON until_conditions (item_id);
  CREATE INDEX decision_conditions_item_idx ON decision_conditions (item_id);

  CREATE TABLE ready_marks (
    item_id INTEGER PRIMARY KEY
      REFERENCES backlog_items(id)
      ON DELETE CASCADE,
    marked_at_ms INTEGER NOT NULL DEFAULT (${NOW_MS})
  ) STRICT;
`;

/**
 * Each write of an item by a Claude Code session (CLAUDE_CODE_SESSION_ID)
 * leaves one event, so a session can list the items it touched. An event
 * outlives its item: `remove` records one, so item_id has no foreign key, as
 * backlog_item_tombstones has none. No later item takes the id of a removed
 * one (BACKLOG_ITEMS_SQL), so the events of an id are the events of one item.
 */
const ITEM_EVENTS_SQL = `
  CREATE TABLE item_events (
    item_id INTEGER NOT NULL,
    session TEXT NOT NULL CHECK (length(trim(session)) > 0),
    action TEXT NOT NULL CHECK (
      action IN (
        'add', 'update', 'wait', 'met', 'ask', 'decide', 'done', 'reopen',
        'remove', 'remove-condition'
      )
    ),
    at_ms INTEGER NOT NULL DEFAULT (${NOW_MS})
  ) STRICT;

  CREATE INDEX item_events_session_idx ON item_events (session);
`;

/**
 * A condition that was removed by its id, as it was (ADR 0003): `content`
 * holds the fields of its kind with its check, met note or answer, as the
 * removal answered them. A tombstone outlives its item, as item_events does,
 * so item_id has no foreign key. No later condition takes the id of a removed
 * one (ADR 0002), so the id names one tombstone.
 */
const CONDITION_TOMBSTONES_SQL = `
  CREATE TABLE condition_tombstones (
    condition_id INTEGER PRIMARY KEY,
    item_id INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (
      kind IN ('blocked-by', 'published', 'clean', 'until', 'decision')
    ),
    content TEXT NOT NULL CHECK (json_type(content) = 'object'),
    created_at_ms INTEGER NOT NULL,
    removed_at_ms INTEGER NOT NULL DEFAULT (${NOW_MS})
  ) STRICT;
`;

/**
 * The repository, title and description that an item was filed with (ADR
 * 0005). A trigger writes the row, so no code path can file an item without
 * it. An item with no row was filed before schema 10: its first text is not
 * recorded. An update may change only `repository_id`, as `repos relink`
 * merges two rows of one real repository (moveRepository).
 *
 * A delete trigger, and not ON DELETE CASCADE, takes the row with its item: a
 * DROP TABLE deletes by foreign key and fires no trigger, so a step that makes
 * backlog_items again and forgets the filed rows fails instead of losing them.
 * Such a step carries the filed rows over and makes the insert trigger again
 * only after the items are back, or the trigger records the text of that day
 * for an item that has no row.
 */
const FILED_ITEMS_SQL = `
  CREATE TABLE filed_items (
    item_id INTEGER PRIMARY KEY
      REFERENCES backlog_items(id)
      ON DELETE RESTRICT,
    repository_id INTEGER NOT NULL
      REFERENCES repositories(id)
      ON DELETE RESTRICT,
    title TEXT NOT NULL,
    description TEXT NOT NULL
  ) STRICT;

  CREATE TRIGGER backlog_items_filed
  AFTER INSERT ON backlog_items
  BEGIN
    INSERT INTO filed_items (item_id, repository_id, title, description)
    VALUES (NEW.id, NEW.repository_id, NEW.title, NEW.description);
  END;

  CREATE TRIGGER backlog_items_filed_delete
  BEFORE DELETE ON backlog_items
  BEGIN
    DELETE FROM filed_items WHERE item_id = OLD.id;
  END;

  CREATE TRIGGER filed_items_update
  BEFORE UPDATE ON filed_items
  WHEN (OLD.item_id, OLD.title, OLD.description)
    IS NOT (NEW.item_id, NEW.title, NEW.description)
  BEGIN
    SELECT RAISE(ABORT, 'an update cannot change the item or the text of a filed item');
  END;
`;

/**
 * The item that a done item was completed into (ADR 0006). `item_status` is
 * always 'done', so its foreign key accepts the row of a done item only, and
 * refuses the reopen of an item whose row is still there (BacklogRepository
 * deletes it first).
 *
 * A delete trigger, and not ON DELETE CASCADE, takes the row with its item,
 * for the reason that FILED_ITEMS_SQL gives.
 */
const COMPLETED_INTO_SQL = `
  CREATE UNIQUE INDEX backlog_items_id_status_idx
  ON backlog_items (id, status);

  CREATE TABLE completed_into (
    item_id INTEGER PRIMARY KEY,
    item_status TEXT GENERATED ALWAYS AS ('done') VIRTUAL,
    kind TEXT NOT NULL CHECK (kind IN ('duplicate', 'merged')),
    into_item_id INTEGER NOT NULL
      REFERENCES backlog_items(id)
      ON DELETE RESTRICT,
    recorded_at_ms INTEGER NOT NULL DEFAULT (${NOW_MS}),
    CHECK (item_id <> into_item_id),
    FOREIGN KEY (item_id, item_status)
      REFERENCES backlog_items (id, status)
      ON DELETE RESTRICT
  ) STRICT;

  CREATE INDEX completed_into_into_idx ON completed_into (into_item_id);

  CREATE TRIGGER backlog_items_completed_into_delete
  BEFORE DELETE ON backlog_items
  BEGIN
    DELETE FROM completed_into WHERE item_id = OLD.id;
  END;
`;

export const SCHEMA_SQL = [
  REPOSITORIES_SQL,
  BACKLOG_ITEMS_SQL,
  BACKLOG_VERSION_SQL,
  BACKLOG_VERSION_TRIGGERS_SQL,
  BACKLOG_VIEWS_SQL,
  BACKLOG_TOUCH_TRIGGER_SQL,
  READINESS_SQL,
  ITEM_EVENTS_SQL,
  CONDITION_TOMBSTONES_SQL,
  FILED_ITEMS_SQL,
  COMPLETED_INTO_SQL,
].join('\n');

const ITEM_COLUMNS = `id, repository_id, title, description, kind, work_type,
  source, created_at_ms, updated_at_ms, completed_at_ms, version`;

/**
 * Schema 7 to 8: every condition takes one id across the kinds, in the order
 * of its creation, and backlog_items takes AUTOINCREMENT (ADR 0002).
 *
 * SQLite cannot add AUTOINCREMENT to a table, so the step makes backlog_items
 * again (sqlite.org/lang_altertable.html#otheralter). With foreign keys on, a
 * DROP TABLE first deletes every row (sqlite.org/foreignkeys.html#fk_schemacommands):
 * that would cascade to the rows that reference the table, or fail on a
 * RESTRICT. The step cannot turn foreign keys off inside its transaction, so it
 * copies every table that references backlog_items to temp, drops them from the
 * children up, makes them again from the parents down, and copies the rows
 * back. The drop of backlog_items drops its triggers with it, and the step
 * makes them again after the rows are back, so the copy writes no version and
 * no tombstone.
 *
 * The conditions take ids in the order of created_at_ms; a tie goes by the
 * order of the kind tables, then by the old id. The new ids start above the
 * greatest old id of any kind, so an old id that an agent wrote down names no
 * condition after the step. The sequence of item ids starts
 * above every id that the file ever gave: a removed item can be the greatest
 * one, and only its tombstone or its events keep its id.
 */
const SCHEMA_7_TO_8_SQL = `
  CREATE TEMP TABLE condition_ids_7 AS
  SELECT
    row_number() OVER (ORDER BY created_at_ms, kind_order, old_id)
      + (SELECT max(id) FROM (
          SELECT coalesce(max(id), 0) AS id FROM blocked_by_conditions
          UNION ALL SELECT coalesce(max(id), 0) FROM published_conditions
          UNION ALL SELECT coalesce(max(id), 0) FROM clean_conditions
          UNION ALL SELECT coalesce(max(id), 0) FROM until_conditions
          UNION ALL SELECT coalesce(max(id), 0) FROM decision_conditions
        )) AS id,
    kind, old_id, item_id, created_at_ms
  FROM (
    SELECT 'blocked-by' AS kind, 1 AS kind_order, id AS old_id, item_id,
      created_at_ms
    FROM blocked_by_conditions
    UNION ALL
    SELECT 'published', 2, id, item_id, created_at_ms FROM published_conditions
    UNION ALL
    SELECT 'clean', 3, id, item_id, created_at_ms FROM clean_conditions
    UNION ALL
    SELECT 'until', 4, id, item_id, created_at_ms FROM until_conditions
    UNION ALL
    SELECT 'decision', 5, id, item_id, created_at_ms FROM decision_conditions
  );

  CREATE TEMP TABLE backlog_items_7 AS SELECT ${ITEM_COLUMNS} FROM backlog_items;
  CREATE TEMP TABLE blocked_by_conditions_7 AS SELECT * FROM blocked_by_conditions;
  CREATE TEMP TABLE published_conditions_7 AS SELECT * FROM published_conditions;
  CREATE TEMP TABLE published_checks_7 AS SELECT * FROM published_checks;
  CREATE TEMP TABLE clean_conditions_7 AS SELECT * FROM clean_conditions;
  CREATE TEMP TABLE clean_checks_7 AS SELECT * FROM clean_checks;
  CREATE TEMP TABLE until_conditions_7 AS SELECT * FROM until_conditions;
  CREATE TEMP TABLE until_met_7 AS SELECT * FROM until_met;
  CREATE TEMP TABLE decision_conditions_7 AS SELECT * FROM decision_conditions;
  CREATE TEMP TABLE decision_answers_7 AS SELECT * FROM decision_answers;
  CREATE TEMP TABLE ready_marks_7 AS SELECT * FROM ready_marks;

  DROP VIEW backlog;
  DROP VIEW repository_backlog_summary;
  DROP TABLE published_checks;
  DROP TABLE clean_checks;
  DROP TABLE until_met;
  DROP TABLE decision_answers;
  DROP TABLE blocked_by_conditions;
  DROP TABLE published_conditions;
  DROP TABLE clean_conditions;
  DROP TABLE until_conditions;
  DROP TABLE decision_conditions;
  DROP TABLE ready_marks;
  DROP TABLE backlog_items;

  ${BACKLOG_ITEMS_SQL}
  INSERT INTO backlog_items (${ITEM_COLUMNS})
  SELECT ${ITEM_COLUMNS} FROM temp.backlog_items_7;

  DELETE FROM sqlite_sequence WHERE name = 'backlog_items';
  INSERT INTO sqlite_sequence (name, seq)
  SELECT 'backlog_items', max(
    (SELECT coalesce(max(id), 0) FROM backlog_items),
    (SELECT coalesce(max(item_id), 0) FROM backlog_item_tombstones),
    (SELECT coalesce(max(item_id), 0) FROM item_events)
  );

  ${BACKLOG_VERSION_TRIGGERS_SQL}
  ${BACKLOG_VIEWS_SQL}
  ${BACKLOG_TOUCH_TRIGGER_SQL}
  ${READINESS_SQL}

  INSERT INTO conditions (id, item_id, kind, created_at_ms)
  SELECT id, item_id, kind, created_at_ms FROM temp.condition_ids_7;

  INSERT INTO blocked_by_conditions (id, item_id, blocking_item_id)
  SELECT ids.id, old.item_id, old.blocking_item_id
  FROM temp.blocked_by_conditions_7 AS old
  JOIN temp.condition_ids_7 AS ids
    ON ids.kind = 'blocked-by' AND ids.old_id = old.id;

  INSERT INTO published_conditions (id, item_id, package_name, version_range)
  SELECT ids.id, old.item_id, old.package_name, old.version_range
  FROM temp.published_conditions_7 AS old
  JOIN temp.condition_ids_7 AS ids
    ON ids.kind = 'published' AND ids.old_id = old.id;

  INSERT INTO published_checks (condition_id, state, detail, checked_at_ms)
  SELECT ids.id, old.state, old.detail, old.checked_at_ms
  FROM temp.published_checks_7 AS old
  JOIN temp.condition_ids_7 AS ids
    ON ids.kind = 'published' AND ids.old_id = old.condition_id;

  INSERT INTO clean_conditions (id, item_id, repository_id, glob)
  SELECT ids.id, old.item_id, old.repository_id, old.glob
  FROM temp.clean_conditions_7 AS old
  JOIN temp.condition_ids_7 AS ids
    ON ids.kind = 'clean' AND ids.old_id = old.id;

  INSERT INTO clean_checks (condition_id, state, detail, checked_at_ms)
  SELECT ids.id, old.state, old.detail, old.checked_at_ms
  FROM temp.clean_checks_7 AS old
  JOIN temp.condition_ids_7 AS ids
    ON ids.kind = 'clean' AND ids.old_id = old.condition_id;

  INSERT INTO until_conditions (id, item_id, text)
  SELECT ids.id, old.item_id, old.text
  FROM temp.until_conditions_7 AS old
  JOIN temp.condition_ids_7 AS ids
    ON ids.kind = 'until' AND ids.old_id = old.id;

  INSERT INTO until_met (condition_id, note, met_at_ms)
  SELECT ids.id, old.note, old.met_at_ms
  FROM temp.until_met_7 AS old
  JOIN temp.condition_ids_7 AS ids
    ON ids.kind = 'until' AND ids.old_id = old.condition_id;

  INSERT INTO decision_conditions (id, item_id, question)
  SELECT ids.id, old.item_id, old.question
  FROM temp.decision_conditions_7 AS old
  JOIN temp.condition_ids_7 AS ids
    ON ids.kind = 'decision' AND ids.old_id = old.id;

  INSERT INTO decision_answers (condition_id, answer, answered_at_ms)
  SELECT ids.id, old.answer, old.answered_at_ms
  FROM temp.decision_answers_7 AS old
  JOIN temp.condition_ids_7 AS ids
    ON ids.kind = 'decision' AND ids.old_id = old.condition_id;

  INSERT INTO ready_marks (item_id, marked_at_ms)
  SELECT item_id, marked_at_ms FROM temp.ready_marks_7;

  DROP TABLE temp.condition_ids_7;
  DROP TABLE temp.backlog_items_7;
  DROP TABLE temp.blocked_by_conditions_7;
  DROP TABLE temp.published_conditions_7;
  DROP TABLE temp.published_checks_7;
  DROP TABLE temp.clean_conditions_7;
  DROP TABLE temp.clean_checks_7;
  DROP TABLE temp.until_conditions_7;
  DROP TABLE temp.until_met_7;
  DROP TABLE temp.decision_conditions_7;
  DROP TABLE temp.decision_answers_7;
  DROP TABLE temp.ready_marks_7;
`;

/**
 * Schema 8 to 9: the tombstones of removed conditions, and item_events takes
 * the action 'remove-condition'.
 *
 * SQLite cannot change the CHECK of a column, so the step makes item_events
 * again (sqlite.org/lang_altertable.html#otheralter). No foreign key, view or
 * trigger names item_events, so the step copies it to temp, drops it, makes it
 * again with its index and copies the rows back with their rowids:
 * sessionEvents reads the events of a session in the order of rowid.
 */
const SCHEMA_8_TO_9_SQL = `
  CREATE TEMP TABLE item_events_8 AS
  SELECT rowid AS event_rowid, item_id, session, action, at_ms
  FROM item_events;

  DROP TABLE item_events;
  ${ITEM_EVENTS_SQL}

  INSERT INTO item_events (rowid, item_id, session, action, at_ms)
  SELECT event_rowid, item_id, session, action, at_ms
  FROM temp.item_events_8;

  DROP TABLE temp.item_events_8;

  ${CONDITION_TOMBSTONES_SQL}
`;

/**
 * The SQL that takes a file from the schema of its key to the next schema.
 * A file at schema 0 is new and takes SCHEMA_SQL.
 */
export const SCHEMA_UPGRADES: ReadonlyMap<number, string> = new Map([
  [
    4,
    [
      `ALTER TABLE backlog_items
       ADD COLUMN version INTEGER NOT NULL DEFAULT 0;
       UPDATE backlog_items SET version = id;
       CREATE INDEX backlog_items_version_idx ON backlog_items (version);
       DROP TRIGGER backlog_items_touch;`,
      BACKLOG_VERSION_SQL,
      BACKLOG_VERSION_TRIGGERS_SQL,
      BACKLOG_TOUCH_TRIGGER_SQL,
    ].join('\n'),
  ],
  // The search index moved to search.sqlite, which an elt pipeline keeps
  // (src/search), so the backlog keeps no full-text index of its own.
  [
    5,
    `DROP TRIGGER backlog_items_fts_insert;
     DROP TRIGGER backlog_items_fts_delete;
     DROP TRIGGER backlog_items_fts_update;
     DROP TABLE backlog_items_fts;`,
  ],
  [6, ITEM_EVENTS_SQL],
  [7, SCHEMA_7_TO_8_SQL],
  [8, SCHEMA_8_TO_9_SQL],
  [9, FILED_ITEMS_SQL],
  [10, COMPLETED_INTO_SQL],
]);
