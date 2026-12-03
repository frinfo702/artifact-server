-- Versions are immutable. An artifact only moves its current_version_id pointer.
CREATE TABLE artifacts (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('doc', 'design')),
  title TEXT NOT NULL,
  current_version_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  deleted_at TEXT
);

-- UNIQUE (artifact_id, number) is the write lock: two writers on the same
-- base both try number = base + 1, and the second batch fails as a whole.
CREATE TABLE versions (
  id TEXT PRIMARY KEY,
  artifact_id TEXT NOT NULL REFERENCES artifacts(id),
  number INTEGER NOT NULL,
  content_token TEXT NOT NULL UNIQUE,
  author TEXT NOT NULL CHECK (author IN ('agent', 'human')),
  base_version_id TEXT REFERENCES versions(id),
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (artifact_id, number)
);

-- Bytes live in R2 at blobs/<sha256>.
CREATE TABLE files (
  version_id TEXT NOT NULL REFERENCES versions(id),
  path TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  size INTEGER NOT NULL,
  media_type TEXT NOT NULL,
  PRIMARY KEY (version_id, path)
);

CREATE TABLE comments (
  id TEXT PRIMARY KEY,
  artifact_id TEXT NOT NULL REFERENCES artifacts(id),
  version_id TEXT NOT NULL REFERENCES versions(id),
  parent_id TEXT REFERENCES comments(id),
  anchor_json TEXT,
  body TEXT NOT NULL,
  author TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX comments_by_version ON comments(version_id);
