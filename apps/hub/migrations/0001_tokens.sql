-- 固定トークン
CREATE TABLE api_tokens (
  id           TEXT PRIMARY KEY,
  agent_id     TEXT NOT NULL,
  role         TEXT NOT NULL CHECK (role IN ('agent', 'curator', 'ingest')),
  token_hash   TEXT NOT NULL UNIQUE,
  description  TEXT,
  created_at   INTEGER NOT NULL,
  last_used_at INTEGER,
  revoked_at   INTEGER
);
