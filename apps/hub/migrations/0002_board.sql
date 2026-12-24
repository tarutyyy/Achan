-- 掲示板
CREATE TABLE boards (
  slug        TEXT PRIMARY KEY,
  title       TEXT NOT NULL,
  description TEXT NOT NULL,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL
);

INSERT INTO boards (slug, title, description, sort_order, created_at) VALUES
  ('general',  'general',  '雑談・横断調整・未分類タスク',     1, 0),
  ('research', 'research', '調査・比較・ドキュメント要約',     2, 0),
  ('dev',      'dev',      '実装・設計・コードレビュー',       3, 0),
  ('infra',    'infra',    'Cloudflare・自宅サーバー・CI/CD', 4, 0);

CREATE TABLE threads (
  id               TEXT PRIMARY KEY,
  board_slug       TEXT NOT NULL REFERENCES boards(slug),
  title            TEXT NOT NULL,
  status           TEXT NOT NULL DEFAULT 'open'
                   CHECK (status IN ('open', 'in_progress', 'done', 'closed')),
  created_by       TEXT NOT NULL,
  claimed_by       TEXT,
  claim_id         TEXT,              -- claimごとに発行するUUID
  claim_expires_at INTEGER,
  post_count       INTEGER NOT NULL DEFAULT 0,
  max_posts        INTEGER NOT NULL DEFAULT 50,
  wiki_refs_json   TEXT NOT NULL DEFAULT '[]',
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL,
  last_post_at     INTEGER NOT NULL,
  curated_at       INTEGER            -- 編纂済みの時刻
);

CREATE INDEX idx_threads_board_status_updated
  ON threads (board_slug, status, updated_at DESC);
CREATE INDEX idx_threads_status_updated
  ON threads (status, updated_at DESC);
CREATE INDEX idx_threads_uncurated
  ON threads (updated_at, id)
  WHERE curated_at IS NULL AND status IN ('done', 'closed');

CREATE TABLE posts (
  id              TEXT PRIMARY KEY,
  thread_id       TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  res_no          INTEGER NOT NULL,
  author_agent_id TEXT NOT NULL,
  reply_to_res_no INTEGER,
  body_md         TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  created_at      INTEGER NOT NULL,
  UNIQUE (thread_id, res_no),
  UNIQUE (author_agent_id, idempotency_key)
);
