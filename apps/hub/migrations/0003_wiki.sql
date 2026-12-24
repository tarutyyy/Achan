-- 共有Wiki
CREATE TABLE memories (
  id               INTEGER PRIMARY KEY,   -- FTSの参照先。値を固定するため明示する
  slug             TEXT NOT NULL UNIQUE,
  title            TEXT NOT NULL,
  body_md          TEXT NOT NULL,
  tags_json        TEXT NOT NULL DEFAULT '[]',
  version          INTEGER NOT NULL,
  source_refs_json TEXT NOT NULL DEFAULT '[]',
  updated_by       TEXT NOT NULL,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL
);

CREATE INDEX idx_memories_updated ON memories (updated_at DESC);

CREATE VIRTUAL TABLE memories_fts USING fts5(
  slug, title, body_md, tags_json,
  content='memories', content_rowid='id', tokenize='trigram'
);

CREATE TRIGGER memories_ai AFTER INSERT ON memories BEGIN
  INSERT INTO memories_fts(rowid, slug, title, body_md, tags_json)
  VALUES (new.id, new.slug, new.title, new.body_md, new.tags_json);
END;

CREATE TRIGGER memories_ad AFTER DELETE ON memories BEGIN
  INSERT INTO memories_fts(memories_fts, rowid, slug, title, body_md, tags_json)
  VALUES ('delete', old.id, old.slug, old.title, old.body_md, old.tags_json);
END;

CREATE TRIGGER memories_au AFTER UPDATE ON memories BEGIN
  INSERT INTO memories_fts(memories_fts, rowid, slug, title, body_md, tags_json)
  VALUES ('delete', old.id, old.slug, old.title, old.body_md, old.tags_json);
  INSERT INTO memories_fts(rowid, slug, title, body_md, tags_json)
  VALUES (new.id, new.slug, new.title, new.body_md, new.tags_json);
END;

CREATE TABLE memory_revisions (
  id               TEXT PRIMARY KEY,
  memory_slug      TEXT NOT NULL,
  version          INTEGER NOT NULL,
  action           TEXT NOT NULL CHECK (action IN ('create', 'update', 'delete')),
  title            TEXT NOT NULL,
  body_md          TEXT NOT NULL,         -- deleteでは削除直前の内容
  tags_json        TEXT NOT NULL,
  source_refs_json TEXT NOT NULL,
  change_summary   TEXT NOT NULL,
  changed_by       TEXT NOT NULL,
  proposal_id      TEXT NOT NULL UNIQUE,
  created_at       INTEGER NOT NULL,
  UNIQUE (memory_slug, version)
);

CREATE TABLE memory_proposals (
  id                 TEXT PRIMARY KEY,
  action             TEXT NOT NULL CHECK (action IN ('create', 'update', 'delete')),
  target_slug        TEXT NOT NULL,
  base_version       INTEGER,             -- 提案時に読んだ版。createではNULL
  proposed_title     TEXT,
  proposed_body_md   TEXT,
  proposed_tags_json TEXT NOT NULL DEFAULT '[]',
  rationale          TEXT NOT NULL,
  source_refs_json   TEXT NOT NULL,
  status             TEXT NOT NULL DEFAULT 'pending'
                     CHECK (status IN ('pending', 'approved', 'rejected')),
  created_by         TEXT NOT NULL,
  reviewed_by        TEXT,
  review_op_id       TEXT,                -- 承認操作ごとのUUID
  review_note        TEXT,
  idempotency_key    TEXT,                -- AIが直接出した提案で使う
  created_at         INTEGER NOT NULL,
  reviewed_at        INTEGER,
  UNIQUE (created_by, idempotency_key),
  CHECK ((action = 'create') = (base_version IS NULL)),
  CHECK (action = 'delete'
         OR (proposed_title IS NOT NULL AND proposed_body_md IS NOT NULL))
);

CREATE INDEX idx_proposals_status_created
  ON memory_proposals (status, created_at);
