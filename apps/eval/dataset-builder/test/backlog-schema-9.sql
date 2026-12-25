-- An empty backlog store at schema 9, the last one that did not keep the text
-- that an item was filed with. The schemas of older stores in
-- apps/cli/src/cli/schema-migration.test.ts hold the same text
-- (docs/copied-code.md, C30).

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
