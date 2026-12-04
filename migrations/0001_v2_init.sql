-- Artifact Server v2 D1 Schema: Global Catalog, Backlinks, FTS5 Search, and Design Versions.
-- Live collaborative block state, op_log, checkpoints, and comments for kind='doc'
-- live inside each document's DocRoom Durable Object embedded SQLite.

CREATE TABLE artifacts (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('doc', 'design')),
  title TEXT NOT NULL,
  share_mode TEXT NOT NULL DEFAULT 'private' CHECK (share_mode IN ('private', 'link')),
  share_role TEXT NOT NULL DEFAULT 'view' CHECK (share_role IN ('view', 'comment', 'edit')),
  share_token TEXT UNIQUE,
  current_version_id TEXT,
  rev INTEGER NOT NULL DEFAULT 0,
  plain_text TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  deleted_at TEXT
);

CREATE INDEX idx_artifacts_updated ON artifacts(updated_at DESC);
CREATE INDEX idx_artifacts_share_token ON artifacts(share_token) WHERE share_token IS NOT NULL;

CREATE TABLE artifact_links (
  from_id TEXT NOT NULL REFERENCES artifacts(id),
  to_id TEXT NOT NULL REFERENCES artifacts(id),
  PRIMARY KEY (from_id, to_id)
);

CREATE INDEX idx_artifact_links_to ON artifact_links(to_id);

CREATE VIRTUAL TABLE artifacts_fts USING fts5(
  artifact_id UNINDEXED,
  title,
  plain_text
);

-- Legacy / maintained kind='design' (.dc.html + canvas.json) storage
CREATE TABLE design_versions (
  id TEXT PRIMARY KEY,
  artifact_id TEXT NOT NULL REFERENCES artifacts(id),
  number INTEGER,
  content_token TEXT NOT NULL UNIQUE,
  message TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (artifact_id, number)
);

CREATE TABLE design_files (
  version_id TEXT NOT NULL REFERENCES design_versions(id),
  path TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  size INTEGER NOT NULL,
  media_type TEXT NOT NULL,
  PRIMARY KEY (version_id, path)
);
