-- 対話ログ
CREATE TABLE interaction_logs (
  seq           INTEGER PRIMARY KEY,      -- 保存した順。FTSの参照先
  id            TEXT NOT NULL UNIQUE,
  platform      TEXT NOT NULL CHECK (platform IN (
    'gemini_web', 'claude_web', 'chatgpt_web',
    'claude_code', 'antigravity', 'codex', 'opencode', 'other'
  )),
  source        TEXT NOT NULL CHECK (source IN ('hook', 'import', 'mcp')),
  session_id    TEXT NOT NULL,
  session_title TEXT,
  message_key   TEXT NOT NULL,            -- サービス側のメッセージIDを優先
  content_hash  TEXT NOT NULL,            -- 伏せ字後のメッセージ全文のSHA-256
  part_index    INTEGER NOT NULL DEFAULT 0,
  part_count    INTEGER NOT NULL DEFAULT 1,
  turn_index    INTEGER NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content       TEXT NOT NULL,
  message_at    INTEGER,                  -- 会話した時刻。不明ならNULL
  received_at   INTEGER NOT NULL,
  skip_curation INTEGER NOT NULL DEFAULT 0 CHECK (skip_curation IN (0, 1)),
  processed_at  INTEGER,
  archived_at   INTEGER,
  UNIQUE (platform, session_id, message_key, content_hash, part_index)
);

CREATE INDEX idx_logs_unprocessed
  ON interaction_logs (seq)
  WHERE processed_at IS NULL AND skip_curation = 0;
CREATE INDEX idx_logs_session
  ON interaction_logs (platform, session_id, turn_index);

CREATE VIRTUAL TABLE logs_fts USING fts5(
  session_title, content,
  content='interaction_logs', content_rowid='seq', tokenize='trigram'
);

CREATE TRIGGER logs_ai AFTER INSERT ON interaction_logs BEGIN
  INSERT INTO logs_fts(rowid, session_title, content)
  VALUES (new.seq, new.session_title, new.content);
END;

CREATE TRIGGER logs_ad AFTER DELETE ON interaction_logs BEGIN
  INSERT INTO logs_fts(logs_fts, rowid, session_title, content)
  VALUES ('delete', old.seq, old.session_title, old.content);
END;

CREATE TRIGGER logs_au AFTER UPDATE OF session_title, content ON interaction_logs BEGIN
  INSERT INTO logs_fts(logs_fts, rowid, session_title, content)
  VALUES ('delete', old.seq, old.session_title, old.content);
  INSERT INTO logs_fts(rowid, session_title, content)
  VALUES (new.seq, new.session_title, new.content);
END;

-- 記録しない会話
CREATE TABLE log_exclusions (
  platform   TEXT NOT NULL,
  session_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (platform, session_id)
);

-- 記録元の稼働状況
CREATE TABLE ingest_status (
  agent_id        TEXT NOT NULL,
  platform        TEXT NOT NULL,
  version         TEXT NOT NULL,
  last_seen_at    INTEGER NOT NULL,
  last_success_at INTEGER,
  error_code      TEXT,
  PRIMARY KEY (agent_id, platform)
);
