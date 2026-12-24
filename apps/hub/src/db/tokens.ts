import type { Role } from "@agent-chan/shared";
import { sha256Hex } from "./util.ts";

export const TOKEN_PREFIX = "ach_";
const LAST_USED_INTERVAL_MS = 5 * 60_000;

export type Principal = { token_id: string; agent_id: string; role: Role };

function generateToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const encoded = btoa(String.fromCharCode(...bytes));
  return TOKEN_PREFIX + encoded.replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

/** 平文のトークンは、この戻り値でしか手に入らない。 */
export async function issueToken(
  db: D1Database,
  input: { agent_id: string; role: Role; description?: string },
  now: number,
): Promise<{ id: string; token: string }> {
  const id = crypto.randomUUID();
  const token = generateToken();
  await db
    .prepare(
      `INSERT INTO api_tokens (id, agent_id, role, token_hash, description, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
    )
    .bind(id, input.agent_id, input.role, await sha256Hex(token), input.description ?? null, now)
    .run();
  return { id, token };
}

export async function authenticateToken(
  db: D1Database,
  token: string,
  now: number,
): Promise<Principal | null> {
  if (!token.startsWith(TOKEN_PREFIX)) return null;
  const row = await db
    .prepare(
      `SELECT id AS token_id, agent_id, role, last_used_at FROM api_tokens
       WHERE token_hash = ?1 AND revoked_at IS NULL`,
    )
    .bind(await sha256Hex(token))
    .first<Principal & { last_used_at: number | null }>();
  if (!row) return null;

  const { last_used_at, ...principal } = row;
  if (last_used_at === null || last_used_at <= now - LAST_USED_INTERVAL_MS) {
    await db
      .prepare("UPDATE api_tokens SET last_used_at = ?1 WHERE id = ?2")
      .bind(now, principal.token_id)
      .run();
  }
  return principal;
}

/** 失効させたらtrue。存在しないか、すでに失効していればfalse。 */
export async function revokeToken(db: D1Database, id: string, now: number): Promise<boolean> {
  const { meta } = await db
    .prepare("UPDATE api_tokens SET revoked_at = ?1 WHERE id = ?2 AND revoked_at IS NULL")
    .bind(now, id)
    .run();
  return meta.changes === 1;
}
