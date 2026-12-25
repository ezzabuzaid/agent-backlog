import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, watch } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { TemporaryFiles } from '@zukhruf/fs';
import { Command, type Completed } from '@zukhruf/process';
import { open } from '@zukhruf/sqlite-open';

import { BacklogRepository } from '@agent-backlog/backlog-store';

import {
  type PrintedCondition,
  conditionsResult,
  doctorResult,
  inspectedItemResult,
  itemResult,
  itemsResult,
  parseJson,
  sessionItemsResult,
} from '../testing/cli-results.ts';
import { cliUnderTest } from '../testing/tested-cli.ts';

const CLI = cliUnderTest(import.meta.url);
const SCHEMA_READ_MARKER = fileURLToPath(
  new URL('../testing/schema-read-marker.ts', import.meta.url),
);

// The readiness tables as schemas 4 to 6 held them (git history of
// src/database/schema.ts).
const READINESS_TABLES_SQL = `
  CREATE TABLE blocked_by_conditions (
    id INTEGER PRIMARY KEY,
    item_id INTEGER NOT NULL REFERENCES backlog_items(id) ON DELETE CASCADE,
    blocking_item_id INTEGER NOT NULL REFERENCES backlog_items(id) ON DELETE RESTRICT,
    created_at_ms INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
    UNIQUE (item_id, blocking_item_id),
    CHECK (item_id <> blocking_item_id)
  ) STRICT;
  CREATE INDEX blocked_by_conditions_blocking_idx
  ON blocked_by_conditions (blocking_item_id);
  CREATE TABLE published_conditions (
    id INTEGER PRIMARY KEY,
    item_id INTEGER NOT NULL REFERENCES backlog_items(id) ON DELETE CASCADE,
    package_name TEXT NOT NULL CHECK (length(trim(package_name)) > 0),
    version_range TEXT NOT NULL CHECK (length(trim(version_range)) > 0),
    created_at_ms INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
    UNIQUE (item_id, package_name, version_range)
  ) STRICT;
  CREATE TABLE published_checks (
    condition_id INTEGER PRIMARY KEY REFERENCES published_conditions(id) ON DELETE CASCADE,
    state TEXT NOT NULL CHECK (state IN ('met', 'not-met', 'unknown')),
    detail TEXT NOT NULL,
    checked_at_ms INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
  ) STRICT;
  CREATE TABLE clean_conditions (
    id INTEGER PRIMARY KEY,
    item_id INTEGER NOT NULL REFERENCES backlog_items(id) ON DELETE CASCADE,
    repository_id INTEGER NOT NULL REFERENCES repositories(id) ON DELETE RESTRICT,
    glob TEXT NOT NULL CHECK (length(trim(glob)) > 0),
    created_at_ms INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
    UNIQUE (item_id, repository_id, glob)
  ) STRICT;
  CREATE TABLE clean_checks (
    condition_id INTEGER PRIMARY KEY REFERENCES clean_conditions(id) ON DELETE CASCADE,
    state TEXT NOT NULL CHECK (state IN ('met', 'not-met', 'unknown')),
    detail TEXT NOT NULL,
    checked_at_ms INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
  ) STRICT;
  CREATE TABLE until_conditions (
    id INTEGER PRIMARY KEY,
    item_id INTEGER NOT NULL REFERENCES backlog_items(id) ON DELETE CASCADE,
    text TEXT NOT NULL CHECK (length(trim(text)) > 0),
    created_at_ms INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
  ) STRICT;
  CREATE TABLE until_met (
    condition_id INTEGER PRIMARY KEY REFERENCES until_conditions(id) ON DELETE CASCADE,
    note TEXT NOT NULL CHECK (length(trim(note)) > 0),
    met_at_ms INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
  ) STRICT;
  CREATE TABLE decision_conditions (
    id INTEGER PRIMARY KEY,
    item_id INTEGER NOT NULL REFERENCES backlog_items(id) ON DELETE CASCADE,
    question TEXT NOT NULL CHECK (length(trim(question)) > 0),
    created_at_ms INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
  ) STRICT;
  CREATE TABLE decision_answers (
    condition_id INTEGER PRIMARY KEY REFERENCES decision_conditions(id) ON DELETE CASCADE,
    answer TEXT NOT NULL CHECK (length(trim(answer)) > 0),
    answered_at_ms INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
  ) STRICT;
  CREATE INDEX clean_conditions_repository_idx ON clean_conditions (repository_id);
  CREATE INDEX until_conditions_item_idx ON until_conditions (item_id);
  CREATE INDEX decision_conditions_item_idx ON decision_conditions (item_id);
  CREATE TABLE ready_marks (
    item_id INTEGER PRIMARY KEY REFERENCES backlog_items(id) ON DELETE CASCADE,
    marked_at_ms INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
  ) STRICT;
`;

// The schema-4 SQL as schema.ts held it before schema 5 (git history of
// src/database/schema.ts). No operation of this build writes a schema-4 file,
// so each test writes one directly: platform setup, the one exception to
// arranging state through the CLI.
const SCHEMA_4_SQL = `
  CREATE TABLE repositories (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL CHECK (length(trim(name)) > 0),
    git_common_directory TEXT NOT NULL UNIQUE
      CHECK (length(trim(git_common_directory)) > 0),
    created_at_ms INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
    last_seen_at_ms INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
  ) STRICT;
  CREATE INDEX repositories_last_seen_idx ON repositories (last_seen_at_ms DESC);

  CREATE TABLE backlog_items (
    id INTEGER PRIMARY KEY,
    repository_id INTEGER NOT NULL REFERENCES repositories(id) ON DELETE RESTRICT,
    title TEXT NOT NULL CHECK (length(trim(title)) > 0),
    description TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL CHECK (kind IN ('feature', 'defect', 'risk', 'debt')),
    work_type TEXT NOT NULL
      CHECK (work_type IN ('business', 'internal', 'change', 'unplanned')),
    source TEXT,
    created_at_ms INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
    updated_at_ms INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
    completed_at_ms INTEGER,
    status TEXT GENERATED ALWAYS AS (
      CASE WHEN completed_at_ms IS NULL THEN 'open' ELSE 'done' END
    ) STORED
  ) STRICT;
  CREATE INDEX backlog_items_repository_status_idx
  ON backlog_items (repository_id, status, updated_at_ms DESC);
  CREATE INDEX backlog_items_repository_kind_idx
  ON backlog_items (repository_id, kind, status);
  CREATE INDEX backlog_items_repository_work_type_idx
  ON backlog_items (repository_id, work_type, status);
  CREATE INDEX backlog_items_global_status_idx
  ON backlog_items (status, updated_at_ms DESC);

  CREATE VIEW backlog AS
  SELECT items.id, repositories.id AS repository_id,
    repositories.name AS repository_name, repositories.git_common_directory,
    items.title, items.description, items.kind, items.work_type, items.status,
    items.source, items.created_at_ms, items.updated_at_ms, items.completed_at_ms
  FROM backlog_items AS items
  JOIN repositories ON repositories.id = items.repository_id;

  CREATE VIEW repository_backlog_summary AS
  SELECT repositories.id, repositories.name, repositories.git_common_directory,
    repositories.created_at_ms, repositories.last_seen_at_ms,
    COUNT(backlog_items.id) AS total_count,
    COUNT(backlog_items.id) FILTER (WHERE backlog_items.status = 'open') AS open_count,
    COUNT(backlog_items.id) FILTER (WHERE backlog_items.status = 'done') AS done_count,
    COUNT(backlog_items.id) FILTER (
      WHERE backlog_items.kind = 'defect' AND backlog_items.status = 'open'
    ) AS open_defect_count,
    MAX(backlog_items.updated_at_ms) AS last_item_update_ms
  FROM repositories
  LEFT JOIN backlog_items ON backlog_items.repository_id = repositories.id
  GROUP BY repositories.id;

  CREATE VIRTUAL TABLE backlog_items_fts USING fts5(
    title, description, source,
    content = 'backlog_items', content_rowid = 'id',
    tokenize = 'unicode61 remove_diacritics 2'
  );

  CREATE TRIGGER backlog_items_touch
  AFTER UPDATE OF repository_id, title, description, kind, work_type, source,
    completed_at_ms
  ON backlog_items FOR EACH ROW
  BEGIN
    UPDATE backlog_items
    SET updated_at_ms = CAST(unixepoch('subsec') * 1000 AS INTEGER)
    WHERE id = NEW.id;
  END;
  CREATE TRIGGER backlog_items_fts_insert AFTER INSERT ON backlog_items
  BEGIN
    INSERT INTO backlog_items_fts (rowid, title, description, source)
    VALUES (NEW.id, NEW.title, NEW.description, NEW.source);
  END;
  CREATE TRIGGER backlog_items_fts_delete AFTER DELETE ON backlog_items
  BEGIN
    INSERT INTO backlog_items_fts (backlog_items_fts, rowid, title, description, source)
    VALUES ('delete', OLD.id, OLD.title, OLD.description, OLD.source);
  END;
  CREATE TRIGGER backlog_items_fts_update
  AFTER UPDATE OF title, description, source ON backlog_items
  BEGIN
    INSERT INTO backlog_items_fts (backlog_items_fts, rowid, title, description, source)
    VALUES ('delete', OLD.id, OLD.title, OLD.description, OLD.source);
    INSERT INTO backlog_items_fts (rowid, title, description, source)
    VALUES (NEW.id, NEW.title, NEW.description, NEW.source);
  END;

  ${READINESS_TABLES_SQL}
  PRAGMA user_version = 4;
`;

// The schema-6 SQL as schema.ts held it before schema 7 (git history of
// src/database/schema.ts), written directly for the same reason as schema 4.
const SCHEMA_6_SQL = `
  CREATE TABLE repositories (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL CHECK (length(trim(name)) > 0),
    git_common_directory TEXT NOT NULL UNIQUE
      CHECK (length(trim(git_common_directory)) > 0),
    created_at_ms INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
    last_seen_at_ms INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
  ) STRICT;
  CREATE INDEX repositories_last_seen_idx ON repositories (last_seen_at_ms DESC);

  CREATE TABLE backlog_items (
    id INTEGER PRIMARY KEY,
    repository_id INTEGER NOT NULL REFERENCES repositories(id) ON DELETE RESTRICT,
    title TEXT NOT NULL CHECK (length(trim(title)) > 0),
    description TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL CHECK (kind IN ('feature', 'defect', 'risk', 'debt')),
    work_type TEXT NOT NULL
      CHECK (work_type IN ('business', 'internal', 'change', 'unplanned')),
    source TEXT,
    created_at_ms INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
    updated_at_ms INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
    completed_at_ms INTEGER,
    status TEXT GENERATED ALWAYS AS (
      CASE WHEN completed_at_ms IS NULL THEN 'open' ELSE 'done' END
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
  CREATE TABLE backlog_version (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    value INTEGER NOT NULL
  ) STRICT;
  INSERT INTO backlog_version (id, value) VALUES (1, 0);
  CREATE TABLE backlog_item_tombstones (
    item_id INTEGER PRIMARY KEY,
    version INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX backlog_item_tombstones_version_idx
  ON backlog_item_tombstones (version);
  CREATE TRIGGER backlog_items_version_insert AFTER INSERT ON backlog_items
  BEGIN
    UPDATE backlog_version SET value = value + 1 WHERE id = 1;
    UPDATE backlog_items
    SET version = (SELECT value FROM backlog_version WHERE id = 1)
    WHERE id = NEW.id;
    DELETE FROM backlog_item_tombstones WHERE item_id = NEW.id;
  END;
  CREATE TRIGGER backlog_items_version_delete AFTER DELETE ON backlog_items
  BEGIN
    UPDATE backlog_version SET value = value + 1 WHERE id = 1;
    INSERT INTO backlog_item_tombstones (item_id, version)
    VALUES (OLD.id, (SELECT value FROM backlog_version WHERE id = 1))
    ON CONFLICT (item_id) DO UPDATE SET version = excluded.version;
  END;

  CREATE VIEW backlog AS
  SELECT items.id, repositories.id AS repository_id,
    repositories.name AS repository_name, repositories.git_common_directory,
    items.title, items.description, items.kind, items.work_type, items.status,
    items.source, items.created_at_ms, items.updated_at_ms, items.completed_at_ms
  FROM backlog_items AS items
  JOIN repositories ON repositories.id = items.repository_id;

  CREATE VIEW repository_backlog_summary AS
  SELECT repositories.id, repositories.name, repositories.git_common_directory,
    repositories.created_at_ms, repositories.last_seen_at_ms,
    COUNT(backlog_items.id) AS total_count,
    COUNT(backlog_items.id) FILTER (WHERE backlog_items.status = 'open') AS open_count,
    COUNT(backlog_items.id) FILTER (WHERE backlog_items.status = 'done') AS done_count,
    COUNT(backlog_items.id) FILTER (
      WHERE backlog_items.kind = 'defect' AND backlog_items.status = 'open'
    ) AS open_defect_count,
    MAX(backlog_items.updated_at_ms) AS last_item_update_ms
  FROM repositories
  LEFT JOIN backlog_items ON backlog_items.repository_id = repositories.id
  GROUP BY repositories.id;

  CREATE TRIGGER backlog_items_touch
  AFTER UPDATE OF repository_id, title, description, kind, work_type, source,
    completed_at_ms
  ON backlog_items FOR EACH ROW
  BEGIN
    UPDATE backlog_version SET value = value + 1 WHERE id = 1;
    UPDATE backlog_items
    SET
      updated_at_ms = CAST(unixepoch('subsec') * 1000 AS INTEGER),
      version = (SELECT value FROM backlog_version WHERE id = 1)
    WHERE id = NEW.id;
  END;

  ${READINESS_TABLES_SQL}

  PRAGMA user_version = 6;
`;

// The schema-7 SQL: schema 6 and the session events, as schema.ts held them
// before schema 8 (git history of src/database/schema.ts), written directly
// for the same reason as schema 4.
const SCHEMA_7_SQL = `
  ${SCHEMA_6_SQL}

  CREATE TABLE item_events (
    item_id INTEGER NOT NULL,
    session TEXT NOT NULL CHECK (length(trim(session)) > 0),
    action TEXT NOT NULL CHECK (
      action IN ('add', 'update', 'wait', 'met', 'ask', 'decide', 'done', 'reopen', 'remove')
    ),
    at_ms INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
  ) STRICT;
  CREATE INDEX item_events_session_idx ON item_events (session);
  CREATE TRIGGER item_events_reused_id AFTER INSERT ON backlog_items
  BEGIN
    DELETE FROM item_events WHERE item_id = NEW.id;
  END;

  PRAGMA user_version = 7;
`;

// The schema-8 SQL as schema.ts held it before schema 9 (git history of
// src/database/schema.ts), written directly for the same reason as schema 4.
const SCHEMA_8_SQL = `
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
  CREATE TABLE conditions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id INTEGER NOT NULL
      REFERENCES backlog_items(id)
      ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (
      kind IN ('blocked-by', 'published', 'clean', 'until', 'decision')
    ),
    created_at_ms INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
    UNIQUE (id, item_id, kind)
  ) STRICT;
  CREATE INDEX conditions_item_idx ON conditions (item_id);
  CREATE TABLE blocked_by_conditions (
    id INTEGER PRIMARY KEY,
    item_id INTEGER NOT NULL,
    kind TEXT GENERATED ALWAYS AS ('blocked-by') VIRTUAL,
    blocking_item_id INTEGER NOT NULL
      REFERENCES backlog_items(id)
      ON DELETE RESTRICT,
    UNIQUE (item_id, blocking_item_id),
    CHECK (item_id <> blocking_item_id),
    FOREIGN KEY (id, item_id, kind)
      REFERENCES conditions (id, item_id, kind)
      ON DELETE CASCADE
  ) STRICT;
  CREATE INDEX blocked_by_conditions_blocking_idx
  ON blocked_by_conditions (blocking_item_id);
  CREATE TABLE published_conditions (
    id INTEGER PRIMARY KEY,
    item_id INTEGER NOT NULL,
    kind TEXT GENERATED ALWAYS AS ('published') VIRTUAL,
    package_name TEXT NOT NULL CHECK (length(trim(package_name)) > 0),
    version_range TEXT NOT NULL CHECK (length(trim(version_range)) > 0),
    UNIQUE (item_id, package_name, version_range),
    FOREIGN KEY (id, item_id, kind)
      REFERENCES conditions (id, item_id, kind)
      ON DELETE CASCADE
  ) STRICT;
  CREATE TABLE published_checks (
    condition_id INTEGER PRIMARY KEY
      REFERENCES published_conditions(id)
      ON DELETE CASCADE,
    state TEXT NOT NULL CHECK (state IN ('met', 'not-met', 'unknown')),
    detail TEXT NOT NULL,
    checked_at_ms INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
  ) STRICT;
  CREATE TABLE clean_conditions (
    id INTEGER PRIMARY KEY,
    item_id INTEGER NOT NULL,
    kind TEXT GENERATED ALWAYS AS ('clean') VIRTUAL,
    repository_id INTEGER NOT NULL
      REFERENCES repositories(id)
      ON DELETE RESTRICT,
    glob TEXT NOT NULL CHECK (length(trim(glob)) > 0),
    UNIQUE (item_id, repository_id, glob),
    FOREIGN KEY (id, item_id, kind)
      REFERENCES conditions (id, item_id, kind)
      ON DELETE CASCADE
  ) STRICT;
  CREATE TABLE clean_checks (
    condition_id INTEGER PRIMARY KEY
      REFERENCES clean_conditions(id)
      ON DELETE CASCADE,
    state TEXT NOT NULL CHECK (state IN ('met', 'not-met', 'unknown')),
    detail TEXT NOT NULL,
    checked_at_ms INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
  ) STRICT;
  CREATE TABLE until_conditions (
    id INTEGER PRIMARY KEY,
    item_id INTEGER NOT NULL,
    kind TEXT GENERATED ALWAYS AS ('until') VIRTUAL,
    text TEXT NOT NULL CHECK (length(trim(text)) > 0),
    FOREIGN KEY (id, item_id, kind)
      REFERENCES conditions (id, item_id, kind)
      ON DELETE CASCADE
  ) STRICT;
  CREATE TABLE until_met (
    condition_id INTEGER PRIMARY KEY
      REFERENCES until_conditions(id)
      ON DELETE CASCADE,
    note TEXT NOT NULL CHECK (length(trim(note)) > 0),
    met_at_ms INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
  ) STRICT;
  CREATE TABLE decision_conditions (
    id INTEGER PRIMARY KEY,
    item_id INTEGER NOT NULL,
    kind TEXT GENERATED ALWAYS AS ('decision') VIRTUAL,
    question TEXT NOT NULL CHECK (length(trim(question)) > 0),
    FOREIGN KEY (id, item_id, kind)
      REFERENCES conditions (id, item_id, kind)
      ON DELETE CASCADE
  ) STRICT;
  CREATE TABLE decision_answers (
    condition_id INTEGER PRIMARY KEY
      REFERENCES decision_conditions(id)
      ON DELETE CASCADE,
    answer TEXT NOT NULL CHECK (length(trim(answer)) > 0),
    answered_at_ms INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
  ) STRICT;
  CREATE INDEX clean_conditions_repository_idx ON clean_conditions (repository_id);
  CREATE INDEX until_conditions_item_idx ON until_conditions (item_id);
  CREATE INDEX decision_conditions_item_idx ON decision_conditions (item_id);
  CREATE TABLE ready_marks (
    item_id INTEGER PRIMARY KEY
      REFERENCES backlog_items(id)
      ON DELETE CASCADE,
    marked_at_ms INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
  ) STRICT;
  CREATE TABLE item_events (
    item_id INTEGER NOT NULL,
    session TEXT NOT NULL CHECK (length(trim(session)) > 0),
    action TEXT NOT NULL CHECK (
      action IN ('add', 'update', 'wait', 'met', 'ask', 'decide', 'done', 'reopen', 'remove')
    ),
    at_ms INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
  ) STRICT;
  CREATE INDEX item_events_session_idx ON item_events (session);

  PRAGMA user_version = 8;
`;

// The schema-9 SQL: schema 8 with the tombstones of removed conditions and
// their event action, as schema.ts held them before schema 10 (git history of
// src/database/schema.ts), written directly for the same reason as schema 4.
const SCHEMA_9_SQL = `
  ${SCHEMA_8_SQL}

  DROP TABLE item_events;
  CREATE TABLE item_events (
    item_id INTEGER NOT NULL,
    session TEXT NOT NULL CHECK (length(trim(session)) > 0),
    action TEXT NOT NULL CHECK (
      action IN (
        'add', 'update', 'wait', 'met', 'ask', 'decide', 'done', 'reopen',
        'remove', 'remove-condition'
      )
    ),
    at_ms INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
  ) STRICT;
  CREATE INDEX item_events_session_idx ON item_events (session);
  CREATE TABLE condition_tombstones (
    condition_id INTEGER PRIMARY KEY,
    item_id INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (
      kind IN ('blocked-by', 'published', 'clean', 'until', 'decision')
    ),
    content TEXT NOT NULL CHECK (json_type(content) = 'object'),
    created_at_ms INTEGER NOT NULL,
    removed_at_ms INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
  ) STRICT;

  PRAGMA user_version = 9;
`;

// The schema-10 SQL: schema 9 with the filed text of each item, as schema.ts
// held it before schema 11 (git history of src/database/schema.ts), written
// directly for the same reason as schema 4.
const SCHEMA_10_SQL = `
  ${SCHEMA_9_SQL}

  CREATE TABLE filed_items (
    item_id INTEGER PRIMARY KEY REFERENCES backlog_items(id) ON DELETE RESTRICT,
    repository_id INTEGER NOT NULL REFERENCES repositories(id) ON DELETE RESTRICT,
    title TEXT NOT NULL,
    description TEXT NOT NULL
  ) STRICT;
  CREATE TRIGGER backlog_items_filed AFTER INSERT ON backlog_items BEGIN
    INSERT INTO filed_items (item_id, repository_id, title, description)
    VALUES (NEW.id, NEW.repository_id, NEW.title, NEW.description);
  END;
  CREATE TRIGGER backlog_items_filed_delete BEFORE DELETE ON backlog_items BEGIN
    DELETE FROM filed_items WHERE item_id = OLD.id;
  END;
  CREATE TRIGGER filed_items_update BEFORE UPDATE ON filed_items
  WHEN (OLD.item_id, OLD.title, OLD.description)
    IS NOT (NEW.item_id, NEW.title, NEW.description)
  BEGIN
    SELECT RAISE(ABORT, 'an update cannot change the item or the text of a filed item');
  END;

  PRAGMA user_version = 10;
`;

// A schema-4 backlog in WAL mode, as the live file is, with two items whose
// ids have gaps, as deletes leave them: #3 and #7, #7 done.
async function schema4Backlog(home: string) {
  const directory = join(home, '.agent-backlog');
  await mkdir(directory);
  // An owner's open sets the write-ahead log.
  using database = open(join(directory, 'backlog.sqlite'));
  database.exec(SCHEMA_4_SQL);
  database.exec(`
    INSERT INTO repositories (id, name, git_common_directory)
    VALUES (1, 'old', '/nowhere/old/.git');
    INSERT INTO backlog_items (id, repository_id, title, kind, work_type)
    VALUES (3, 1, 'stale session sign-out', 'defect', 'unplanned'),
           (7, 1, 'zebra crossing timeout', 'risk', 'internal');
    UPDATE backlog_items SET completed_at_ms = 1 WHERE id = 7;
  `);
  return directory;
}

// HOME points the CLI at a backlog database inside the test's own folder.
// The CLI gets no OPENROUTER_API_KEY, so no search makes a paid call. It runs
// as the Claude Code session of `session`, or outside Claude Code without it.
function cliEnvironment(home: string, session?: string) {
  return {
    ...Object.fromEntries(
      Object.entries(process.env).filter(
        ([name]) =>
          name !== 'OPENROUTER_API_KEY' &&
          name !== 'CLAUDE_CODE_SESSION_ID' &&
          name !== 'AGENT_BACKLOG_URL',
      ),
    ),
    HOME: home,
    ...(session === undefined ? {} : { CLAUDE_CODE_SESSION_ID: session }),
  };
}

async function agentBacklog(
  home: string,
  cwd: string,
  args: string[],
  session?: string,
) {
  const {
    exitCode: status,
    stdout,
    stderr,
  } = await new Command(process.execPath, ['--no-warnings', CLI, ...args], {
    cwd,
    env: cliEnvironment(home, session),
    clock: globalThis,
  }).run();
  return { status, stdout, stderr };
}

async function gitRepository(root: string, name: string) {
  const directory = join(root, name);
  await mkdir(directory);
  execFileSync('git', ['init', '--quiet'], { cwd: directory });
  return directory;
}

const ids = (stdout: string) =>
  itemsResult
    .parse(JSON.parse(stdout))
    .items.map((item) => item.id)
    .sort((left, right) => left - right);

test('a schema-4 backlog opens as schema 11 with its items, their ids and their search', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-migration-',
  );
  const home = folder.path;
  await schema4Backlog(home);
  const alpha = await gitRepository(home, 'alpha');

  const opened = await agentBacklog(home, alpha, ['items', 'list', '--json']);

  assert.equal(opened.status, 0, opened.stderr || opened.stdout);
  const listed = await agentBacklog(home, alpha, [
    'items',
    'list',
    '--all',
    '--json',
  ]);
  assert.deepEqual(ids(listed.stdout), [3, 7]);
  const found = await agentBacklog(home, alpha, [
    'items',
    'list',
    '--all',
    '--query',
    'zebra',
    '--json',
  ]);
  assert.deepEqual(ids(found.stdout), [7]);
  const doctor = await agentBacklog(home, alpha, ['doctor', '--json']);
  const report = doctorResult.parse(JSON.parse(doctor.stdout));
  assert.equal(report.ok, true, doctor.stdout);
  assert.deepEqual(
    report.checks
      .filter((check) => ['Schema', 'Integrity'].includes(check.label))
      .map((check) => check.detail),
    ['Version 11', 'PRAGMA integrity_check passed'],
  );
});

// A schema-6 backlog in WAL mode with two items, #3 and #7, #7 done.
async function schema6Backlog(home: string) {
  const directory = join(home, '.agent-backlog');
  await mkdir(directory);
  // An owner's open sets the write-ahead log.
  using database = open(join(directory, 'backlog.sqlite'));
  database.exec(SCHEMA_6_SQL);
  database.exec(`
    INSERT INTO repositories (id, name, git_common_directory)
    VALUES (1, 'old', '/nowhere/old/.git');
    INSERT INTO backlog_items (id, repository_id, title, kind, work_type)
    VALUES (3, 1, 'stale session sign-out', 'defect', 'unplanned'),
           (7, 1, 'zebra crossing timeout', 'risk', 'internal');
    UPDATE backlog_items SET completed_at_ms = 1 WHERE id = 7;
  `);
}

test('a schema-6 backlog opens as schema 11 with its items and no session events, and records the writes of a session after', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-migration-',
  );
  const home = folder.path;
  await schema6Backlog(home);
  const alpha = await gitRepository(home, 'alpha');

  const opened = await agentBacklog(home, alpha, [
    'items',
    'list',
    '--session',
    'session-a',
    '--json',
  ]);

  assert.equal(opened.status, 0, opened.stderr || opened.stdout);
  assert.deepEqual(itemsResult.parse(JSON.parse(opened.stdout)).items, []);
  const listed = await agentBacklog(home, alpha, [
    'items',
    'list',
    '--all',
    '--json',
  ]);
  assert.deepEqual(
    itemsResult
      .parse(JSON.parse(listed.stdout))
      .items.sort((left, right) => left.id - right.id)
      .map((item) => [item.id, item.title, item.status]),
    [
      [3, 'stale session sign-out', 'open'],
      [7, 'zebra crossing timeout', 'done'],
    ],
  );
  const doctor = await agentBacklog(home, alpha, ['doctor', '--json']);
  const report = doctorResult.parse(JSON.parse(doctor.stdout));
  assert.equal(report.ok, true, doctor.stdout);
  assert.deepEqual(
    report.checks
      .filter((check) => ['Schema', 'Integrity'].includes(check.label))
      .map((check) => check.detail),
    ['Version 11', 'PRAGMA integrity_check passed'],
  );
  const done = await agentBacklog(
    home,
    alpha,
    ['items', 'complete', '3', '--json'],
    'session-a',
  );
  assert.equal(done.status, 0, done.stderr || done.stdout);
  const written = await agentBacklog(home, alpha, [
    'items',
    'list',
    '--session',
    'session-a',
    '--all',
    '--json',
  ]);
  assert.deepEqual(
    sessionItemsResult
      .parse(JSON.parse(written.stdout))
      .items.map((item) => [
        item.id,
        item.sessionEvents.map((event) => event.action),
      ]),
    [[3, ['done']]],
  );
});

test('after a schema-4 backlog opens, its changes give every old item, then each later write and delete after them', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-migration-',
  );
  const home = folder.path;
  const directory = await schema4Backlog(home);
  const alpha = await gitRepository(home, 'alpha');
  await agentBacklog(home, alpha, ['items', 'list', '--all', '--json']);
  const changes = (since: number | null) => {
    const repository = new BacklogRepository(directory, { readOnly: true });
    try {
      return [...repository.changes(since)];
    } finally {
      repository.close();
    }
  };

  const old = changes(null);
  const added = await agentBacklog(home, alpha, [
    'items',
    'create',
    '--title',
    'filed after the migration',
    '--kind',
    'debt',
    '--work-type',
    'internal',
    '--json',
  ]);
  await agentBacklog(home, alpha, ['items', 'complete', '3', '--json']);
  await agentBacklog(home, alpha, ['items', 'delete', '7', '--yes', '--json']);
  const later = changes(old.at(-1)?.version ?? null);

  const shape = (change: (typeof old)[number]) =>
    'deleted' in change
      ? ['deleted', change.deleted.id]
      : [change.id, change.title, change.status];
  assert.deepEqual(old.map(shape), [
    [3, 'stale session sign-out', 'open'],
    [7, 'zebra crossing timeout', 'done'],
  ]);
  assert.equal(added.status, 0, added.stderr || added.stdout);
  // Each write after the migration comes after every old item, in commit
  // order, so a cursor saved at the last old item misses none of them.
  assert.deepEqual(later.map(shape), [
    [
      itemResult.parse(JSON.parse(added.stdout)).item.id,
      'filed after the migration',
      'open',
    ],
    [3, 'stale session sign-out', 'done'],
    ['deleted', 7],
  ]);
  assert.deepEqual(changes(later.at(-1)?.version ?? null), []);
});

test('sessions that wait on a write lock to open a schema-4 backlog all succeed', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-migration-',
  );
  const home = folder.path;
  const directory = await schema4Backlog(home);
  const alpha = await gitRepository(home, 'alpha');
  const reads = join(home, 'schema-reads');
  await mkdir(reads);
  // Another session holds the write lock, as a session does while it
  // migrates, so every CLI read schema 4 before it waits for the lock.
  const runs: Promise<Completed>[] = [];
  {
    using holder = open(join(directory, 'backlog.sqlite'));
    holder.exec('BEGIN IMMEDIATE');
    // SQLite shows no waiter, so the lock goes once each CLI has read schema
    // 4, its last statement before it waits for the lock: its busy timeout
    // starts then. Under load the CLIs start slowly, and a fixed wait spent
    // their timeouts. A CLI that exits first ends the wait too.
    const allRead: PromiseWithResolvers<void> = Promise.withResolvers();
    using watching = new DisposableStack();
    watching.adopt(
      watch(reads, () => {
        if (readdirSync(reads).length === runs.length) allRead.resolve();
      }),
      (watcher) => {
        watcher.close();
      },
    );

    runs.push(
      ...Array.from({ length: 4 }, () =>
        new Command(
          process.execPath,
          [
            '--no-warnings',
            '--import',
            SCHEMA_READ_MARKER,
            CLI,
            'items',
            'list',
            '--all',
            '--json',
          ],
          {
            cwd: alpha,
            env: { ...cliEnvironment(home), SCHEMA_READS: reads },
            clock: globalThis,
          },
        ).run(),
      ),
    );
    // A CLI's failure shows in the assertion below.
    await Promise.allSettled([Promise.race([allRead.promise, ...runs])]);
    holder.exec('ROLLBACK');
  }
  const completed = await Promise.all(runs);

  assert.deepEqual(
    completed.map((run) => (run.exitCode === 0 ? ids(run.stdout) : run)),
    Array.from({ length: 4 }, () => [3, 7]),
  );
});

// A schema-7 backlog whose conditions of each kind start their ids at 1, as
// each kind table gave them, with times that set their order:
// - #1 is open and has no condition, and was ready at the last `ready`.
// - #2 is blocked by #1 (1000), waits on @fake/pkg@^1, met (1000), and on a
//   clean src/** in its repository, met (900).
// - #3 waits until "a third copy appears", met with a note (1100), and on a
//   decision, answered (1050).
// - #4 waits on a decision with no answer (1300).
// - #5 waits until "the release ships" (1200).
// - #9, the greatest id, was removed by session-a.
async function schema7Backlog(home: string, gitCommonDirectory: string) {
  const directory = join(home, '.agent-backlog');
  await mkdir(directory);
  // An owner's open sets the write-ahead log.
  using database = open(join(directory, 'backlog.sqlite'));
  database.exec(SCHEMA_7_SQL);
  database
    .prepare(
      `INSERT INTO repositories (id, name, git_common_directory)
       VALUES (1, 'alpha', ?)`,
    )
    .run(gitCommonDirectory);
  database.exec(`
    INSERT INTO backlog_items (id, repository_id, title, kind, work_type)
    VALUES (1, 1, 'publish the parser', 'feature', 'internal'),
           (2, 1, 'adopt the parser', 'feature', 'internal'),
           (3, 1, 'extract the helper', 'debt', 'internal'),
           (4, 1, 'pick a clock', 'feature', 'internal'),
           (5, 1, 'announce the release', 'feature', 'business'),
           (9, 1, 'removed last', 'debt', 'internal');
    DELETE FROM backlog_items WHERE id = 9;
    INSERT INTO item_events (item_id, session, action)
    VALUES (9, 'session-a', 'remove');

    INSERT INTO blocked_by_conditions (id, item_id, blocking_item_id, created_at_ms)
    VALUES (1, 2, 1, 1000);
    INSERT INTO published_conditions (id, item_id, package_name, version_range, created_at_ms)
    VALUES (1, 2, '@fake/pkg', '^1', 1000);
    INSERT INTO published_checks (condition_id, state, detail)
    VALUES (1, 'met', '@fake/pkg 1.2.0 satisfies ^1');
    INSERT INTO clean_conditions (id, item_id, repository_id, glob, created_at_ms)
    VALUES (1, 2, 1, 'src/**', 900);
    INSERT INTO clean_checks (condition_id, state, detail)
    VALUES (1, 'met', 'No uncommitted files match src/**');
    INSERT INTO until_conditions (id, item_id, text, created_at_ms)
    VALUES (1, 3, 'a third copy appears', 1100),
           (40, 5, 'the release ships', 1200);
    INSERT INTO until_met (condition_id, note) VALUES (1, 'packages/x copies it');
    INSERT INTO decision_conditions (id, item_id, question, created_at_ms)
    VALUES (1, 3, 'Which name?', 1050),
           (2, 4, 'Which clock?', 1300);
    INSERT INTO decision_answers (condition_id, answer) VALUES (1, 'helpers');
    INSERT INTO ready_marks (item_id) VALUES (1);
  `);
}

test('a schema-7 backlog opens as schema 11 with one id for each condition across the kinds, and keeps every condition, its check, note and answer, and the readiness of each item', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-migration-',
  );
  const home = folder.path;
  const alpha = await gitRepository(home, 'alpha');
  await schema7Backlog(home, join(alpha, '.git'));

  const listed = await agentBacklog(home, alpha, [
    'items',
    'list',
    '--all',
    '--json',
  ]);

  assert.equal(listed.status, 0, listed.stderr || listed.stdout);
  const doctor = doctorResult.parse(
    JSON.parse((await agentBacklog(home, alpha, ['doctor', '--json'])).stdout),
  );
  assert.equal(doctor.ok, true, JSON.stringify(doctor));
  assert.deepEqual(
    doctor.checks
      .filter((check) => ['Schema', 'Integrity'].includes(check.label))
      .map((check) => check.detail),
    ['Version 11', 'PRAGMA integrity_check passed'],
  );
  assert.deepEqual(
    itemsResult
      .parse(JSON.parse(listed.stdout))
      .items.sort((left, right) => left.id - right.id)
      .map((item) => [item.id, item.readiness]),
    [
      [1, 'ready'],
      [2, 'waiting'],
      [3, 'ready'],
      [4, 'waiting'],
      [5, 'waiting'],
    ],
  );
  const inspected = await Array.fromAsync(
    [2, 3, 4, 5],
    async (id) =>
      inspectedItemResult.parse(
        JSON.parse(
          (
            await agentBacklog(home, alpha, [
              'items',
              'inspect',
              String(id),
              '--json',
            ])
          ).stdout,
        ),
      ).item,
  );
  const conditions = inspected.flatMap((item) => item.conditions);
  const shape = (condition: PrintedCondition) => {
    const { id, kind, itemId, createdAtMs } = condition;
    switch (condition.kind) {
      case 'blocked-by':
        return [id, kind, itemId, createdAtMs, condition.blockingItemId];
      case 'published':
        return [
          id,
          kind,
          itemId,
          createdAtMs,
          condition.packageName,
          condition.range,
          condition.check?.detail,
        ];
      case 'clean':
        return [
          id,
          kind,
          itemId,
          createdAtMs,
          condition.glob,
          condition.check?.state,
        ];
      case 'until':
        return [
          id,
          kind,
          itemId,
          createdAtMs,
          condition.text,
          condition.met?.note ?? null,
        ];
      case 'decision':
        return [
          id,
          kind,
          itemId,
          createdAtMs,
          condition.question,
          condition.answer?.text ?? null,
        ];
    }
  };
  // One sequence in the order of creation, above the greatest old id (40); a
  // tie goes by the order of the kind tables.
  assert.deepEqual(
    conditions.map(shape).sort(([a], [b]) => Number(a) - Number(b)),
    [
      [41, 'clean', 2, 900, 'src/**', 'met'],
      [42, 'blocked-by', 2, 1000, 1],
      [
        43,
        'published',
        2,
        1000,
        '@fake/pkg',
        '^1',
        '@fake/pkg 1.2.0 satisfies ^1',
      ],
      [44, 'decision', 3, 1050, 'Which name?', 'helpers'],
      [45, 'until', 3, 1100, 'a third copy appears', 'packages/x copies it'],
      [46, 'until', 5, 1200, 'the release ships', null],
      [47, 'decision', 4, 1300, 'Which clock?', null],
    ],
  );
  const decisions = conditionsResult.parse(
    JSON.parse(
      (
        await agentBacklog(home, alpha, [
          'conditions',
          'list',
          '--kind',
          'decision',
          '--state',
          'not-met',
          '--all',
          '--json',
        ])
      ).stdout,
    ),
  ).conditions;
  assert.deepEqual(
    decisions.map((decision) => [decision.id, decision.itemId]),
    [[47, 4]],
  );
  const ready = itemsResult.parse(
    JSON.parse(
      (await agentBacklog(home, alpha, ['ready', '--all', '--json'])).stdout,
    ),
  ).items;
  assert.deepEqual(
    ready.map((entry) => [entry.id, entry.newlyReady]),
    [
      [3, true],
      [1, false],
    ],
  );
});

test('after a schema-7 backlog opens, an until condition is met by its new id, its old id names no condition, and a new item does not take the id of the removed last item', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-migration-',
  );
  const home = folder.path;
  const alpha = await gitRepository(home, 'alpha');
  await schema7Backlog(home, join(alpha, '.git'));

  const metByOldId = await agentBacklog(home, alpha, [
    'conditions',
    'resolve',
    '40',
    '--message',
    'v2 is out',
    '--json',
  ]);
  const met = await agentBacklog(home, alpha, [
    'conditions',
    'resolve',
    '46',
    '--message',
    'v2 is out',
    '--json',
  ]);
  const added = await agentBacklog(home, alpha, [
    'items',
    'create',
    '--title',
    'filed after the migration',
    '--kind',
    'debt',
    '--work-type',
    'internal',
    '--json',
  ]);

  assert.notEqual(metByOldId.status, 0, metByOldId.stdout);
  assert.match(metByOldId.stderr, /40/);
  assert.equal(met.status, 0, met.stderr || met.stdout);
  const { item: shown } = inspectedItemResult.parse(
    JSON.parse(
      (await agentBacklog(home, alpha, ['items', 'inspect', '5', '--json']))
        .stdout,
    ),
  );
  assert.deepEqual([shown.id, shown.readiness], [5, 'ready']);
  assert.partialDeepStrictEqual(shown.conditions[0], {
    met: { note: 'v2 is out' },
  });
  assert.equal(added.status, 0, added.stderr || added.stdout);
  assert.equal(itemResult.parse(JSON.parse(added.stdout)).item.id, 10);
});

test('an item added after the greatest item is removed does not take its id', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-migration-',
  );
  const home = folder.path;
  const alpha = await gitRepository(home, 'alpha');
  const add = async (title: string): Promise<number> => {
    const added = await agentBacklog(home, alpha, [
      'items',
      'create',
      '--title',
      title,
      '--kind',
      'debt',
      '--work-type',
      'internal',
      '--json',
    ]);
    return itemResult.parse(JSON.parse(added.stdout)).item.id;
  };
  await add('first');
  const removed = await add('removed');
  await agentBacklog(home, alpha, [
    'items',
    'delete',
    String(removed),
    '--yes',
    '--json',
  ]);

  const next = await add('next');

  assert.equal(next, removed + 1);
});

test('a condition added after the greatest condition is removed with its item does not take its id', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-migration-',
  );
  const home = folder.path;
  const alpha = await gitRepository(home, 'alpha');
  const addWaiting = async (title: string) => {
    const added = await agentBacklog(home, alpha, [
      'items',
      'create',
      '--title',
      title,
      '--kind',
      'debt',
      '--work-type',
      'internal',
      '--event',
      'a third copy appears',
      '--json',
    ]);
    return inspectedItemResult.parse(JSON.parse(added.stdout)).item;
  };
  const removed = await addWaiting('removed');
  await agentBacklog(home, alpha, [
    'items',
    'delete',
    String(removed.id),
    '--yes',
    '--json',
  ]);

  const next = await addWaiting('next');

  assert.equal(next.conditions[0]?.id, (removed.conditions[0]?.id ?? 0) + 1);
});

// A schema-8 backlog: #2 waits until "the release ships" (condition 5), and
// session-a wrote #2, then #1, then #2 again, at times out of that order.
async function schema8Backlog(home: string, gitCommonDirectory: string) {
  const directory = join(home, '.agent-backlog');
  await mkdir(directory);
  // An owner's open sets the write-ahead log.
  using database = open(join(directory, 'backlog.sqlite'));
  database.exec(SCHEMA_8_SQL);
  database
    .prepare(
      `INSERT INTO repositories (id, name, git_common_directory)
       VALUES (1, 'alpha', ?)`,
    )
    .run(gitCommonDirectory);
  database.exec(`
    INSERT INTO backlog_items (id, repository_id, title, kind, work_type)
    VALUES (1, 1, 'publish the parser', 'feature', 'internal'),
           (2, 1, 'announce the release', 'feature', 'business');
    INSERT INTO conditions (id, item_id, kind) VALUES (5, 2, 'until');
    INSERT INTO until_conditions (id, item_id, text)
    VALUES (5, 2, 'the release ships');
    INSERT INTO item_events (item_id, session, action, at_ms)
    VALUES (2, 'session-a', 'add', 300),
           (1, 'session-a', 'add', 200),
           (2, 'session-a', 'wait', 100);
  `);
  return directory;
}

test('a schema-8 backlog opens as schema 11 with its session events in their order, and a condition removed after it leaves its event and frees its item', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-migration-',
  );
  const home = folder.path;
  const alpha = await gitRepository(home, 'alpha');
  const directory = await schema8Backlog(home, join(alpha, '.git'));

  const opened = await agentBacklog(home, alpha, [
    'items',
    'list',
    '--session',
    'session-a',
    '--all',
    '--json',
  ]);

  assert.equal(opened.status, 0, opened.stderr || opened.stdout);
  const events = (stdout: string) =>
    sessionItemsResult
      .parse(JSON.parse(stdout))
      .items.sort((left, right) => left.id - right.id)
      .map((item) => [
        item.id,
        item.sessionEvents.map((event) => [event.action, event.atMs]),
      ]);
  assert.deepEqual(events(opened.stdout), [
    [1, [['add', 200]]],
    [
      2,
      [
        ['add', 300],
        ['wait', 100],
      ],
    ],
  ]);
  const doctor = doctorResult.parse(
    JSON.parse((await agentBacklog(home, alpha, ['doctor', '--json'])).stdout),
  );
  assert.equal(doctor.ok, true, JSON.stringify(doctor));
  assert.deepEqual(
    doctor.checks
      .filter((check) => ['Schema', 'Integrity'].includes(check.label))
      .map((check) => check.detail),
    ['Version 11', 'PRAGMA integrity_check passed'],
  );
  const store = new BacklogRepository(directory);
  try {
    const removed = store.conditions.remove(5, {
      session: 'session-a',
      action: 'remove-condition',
    });
    assert.deepEqual(removed, {
      kind: 'until',
      id: 5,
      itemId: 2,
      createdAtMs: removed.createdAtMs,
      text: 'the release ships',
      met: null,
      removedAtMs: removed.removedAtMs,
    });
    assert.deepEqual(
      store
        .sessionEvents('session-a')
        .get(2)
        ?.map((event) => event.action),
      ['add', 'wait', 'remove-condition'],
    );
    // No operation of the backlog reads a tombstone, so the test reads the file.
    using database = open(join(directory, 'backlog.sqlite'), {
      readOnly: true,
    });
    assert.deepEqual(
      database
        .prepare(
          `SELECT condition_id, item_id, kind, content, created_at_ms,
             removed_at_ms
           FROM condition_tombstones`,
        )
        .all()
        .map((row) => ({ ...row, content: parseJson(String(row.content)) })),
      [
        {
          condition_id: 5,
          item_id: 2,
          kind: 'until',
          content: { text: 'the release ships', met: null },
          created_at_ms: removed.createdAtMs,
          removed_at_ms: removed.removedAtMs,
        },
      ],
    );
  } finally {
    store.close();
  }
  const listed = await agentBacklog(home, alpha, [
    'items',
    'list',
    '--all',
    '--json',
  ]);
  assert.deepEqual(
    itemsResult
      .parse(JSON.parse(listed.stdout))
      .items.sort((left, right) => left.id - right.id)
      .map((item) => [item.id, item.readiness]),
    [
      [1, 'ready'],
      [2, 'ready'],
    ],
  );
});

// A schema-9 backlog with one item, #1.
async function schema9Backlog(home: string, gitCommonDirectory: string) {
  const directory = join(home, '.agent-backlog');
  await mkdir(directory);
  // An owner's open sets the write-ahead log.
  using database = open(join(directory, 'backlog.sqlite'));
  database.exec(SCHEMA_9_SQL);
  database
    .prepare(
      `INSERT INTO repositories (id, name, git_common_directory)
       VALUES (1, 'alpha', ?)`,
    )
    .run(gitCommonDirectory);
  database.exec(`
    INSERT INTO backlog_items (id, repository_id, title, kind, work_type)
    VALUES (1, 1, 'filed long ago', 'debt', 'internal');
  `);
  return directory;
}

test('a schema-9 backlog opens as schema 11 with no filed text for its items, also after an update, and with the filed text of an item filed after', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-migration-',
  );
  const home = folder.path;
  const alpha = await gitRepository(home, 'alpha');
  const directory = await schema9Backlog(home, join(alpha, '.git'));

  const updated = await agentBacklog(home, alpha, [
    'items',
    'update',
    '1',
    '--title',
    'edited after the migration',
    '--json',
  ]);
  const added = await agentBacklog(home, alpha, [
    'items',
    'create',
    '--title',
    'filed after the migration',
    '--kind',
    'debt',
    '--work-type',
    'internal',
    '--json',
  ]);

  assert.equal(updated.status, 0, updated.stderr || updated.stdout);
  assert.equal(added.status, 0, added.stderr || added.stdout);
  const doctor = doctorResult.parse(
    JSON.parse((await agentBacklog(home, alpha, ['doctor', '--json'])).stdout),
  );
  assert.equal(doctor.ok, true, JSON.stringify(doctor));
  assert.deepEqual(
    doctor.checks
      .filter((check) => ['Schema', 'Integrity'].includes(check.label))
      .map((check) => check.detail),
    ['Version 11', 'PRAGMA integrity_check passed'],
  );
  const listed = await agentBacklog(home, alpha, ['items', 'list', '--json']);
  assert.deepEqual(
    itemsResult
      .parse(JSON.parse(listed.stdout))
      .items.map((item) => item.title)
      .sort(),
    ['edited after the migration', 'filed after the migration'],
  );
  // No command shows the filed text, so the test reads the file.
  using database = open(join(directory, 'backlog.sqlite'), { readOnly: true });
  assert.deepEqual(
    database
      .prepare('SELECT item_id, title FROM filed_items')
      .all()
      .map((row) => ({ ...row })),
    [
      {
        item_id: itemResult.parse(JSON.parse(added.stdout)).item.id,
        title: 'filed after the migration',
      },
    ],
  );
});

test('a schema-10 backlog opens as schema 11 with its items, their filed text and no link, and a done item of it can then be completed into another', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-migration-',
  );
  const home = folder.path;
  const alpha = await gitRepository(home, 'alpha');
  const directory = join(home, '.agent-backlog');
  await mkdir(directory);
  {
    // An owner's open sets the write-ahead log.
    using database = open(join(directory, 'backlog.sqlite'));
    database.exec(SCHEMA_10_SQL);
    database.exec(`
      INSERT INTO repositories (id, name, git_common_directory)
      VALUES (1, 'alpha', '/nowhere/alpha/.git');
      INSERT INTO backlog_items (id, repository_id, title, kind, work_type)
      VALUES (1, 1, 'stays', 'debt', 'internal'),
             (2, 1, 'closed long ago', 'debt', 'internal');
      UPDATE backlog_items SET completed_at_ms = 5 WHERE id = 2;
    `);
  }

  const listed = await agentBacklog(home, alpha, [
    'items',
    'list',
    '--all',
    '--json',
  ]);
  const doctor = doctorResult.parse(
    JSON.parse((await agentBacklog(home, alpha, ['doctor', '--json'])).stdout),
  );

  assert.deepEqual(ids(listed.stdout), [1, 2]);
  assert.deepEqual(
    itemsResult
      .parse(JSON.parse(listed.stdout))
      .items.map((item) => item['completedInto']),
    [null, null],
  );
  assert.equal(doctor.ok, true, JSON.stringify(doctor));
  assert.deepEqual(
    doctor.checks
      .filter((check) => ['Schema', 'Integrity'].includes(check.label))
      .map((check) => check.detail),
    ['Version 11', 'PRAGMA integrity_check passed'],
  );
  const store = new BacklogRepository(directory);
  try {
    const linked = store.complete(2, { kind: 'duplicate', itemId: 1 });
    assert.deepEqual(
      [linked.completedAtMs, linked.completedInto],
      [5, { kind: 'duplicate', itemId: 1, itemTitle: 'stays' }],
    );
  } finally {
    store.close();
  }
  // No command shows the filed text, so the test reads the file.
  using database = open(join(directory, 'backlog.sqlite'), { readOnly: true });
  assert.deepEqual(
    database
      .prepare('SELECT item_id, title FROM filed_items ORDER BY item_id')
      .all()
      .map((row) => ({ ...row })),
    [
      { item_id: 1, title: 'stays' },
      { item_id: 2, title: 'closed long ago' },
    ],
  );
});
