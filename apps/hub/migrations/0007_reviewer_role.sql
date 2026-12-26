-- 提案を承認できる役割を足す。CHECKは後から変えられないため、表を作り直して写す
CREATE TABLE api_tokens_new (
  id           TEXT PRIMARY KEY,
  agent_id     TEXT NOT NULL,
  role         TEXT NOT NULL CHECK (role IN ('agent', 'reviewer', 'curator', 'ingest')),
  token_hash   TEXT NOT NULL UNIQUE,
  description  TEXT,
  created_at   INTEGER NOT NULL,
  last_used_at INTEGER,
  revoked_at   INTEGER
);

INSERT INTO api_tokens_new (id, agent_id, role, token_hash, description, created_at, last_used_at, revoked_at)
SELECT id, agent_id, role, token_hash, description, created_at, last_used_at, revoked_at FROM api_tokens;

DROP TABLE api_tokens;
ALTER TABLE api_tokens_new RENAME TO api_tokens;
