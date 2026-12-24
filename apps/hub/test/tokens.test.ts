import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { authenticateToken, issueToken, revokeToken } from "../src/db/tokens.ts";

const NOW = 1_800_000_000_000;
const MINUTE = 60_000;
const issue = () => issueToken(env.DB, { agent_id: "claude-code", role: "agent" }, NOW);
const lastUsed = () => env.DB.prepare("SELECT last_used_at FROM api_tokens").first("last_used_at");

describe("トークン", () => {
  it("発行したトークンで、本人と役割が分かる", async () => {
    const { id, token } = await issue();
    expect(token).toMatch(/^ach_[A-Za-z0-9_-]{43}$/);
    expect(await authenticateToken(env.DB, token, NOW)).toEqual({
      token_id: id,
      agent_id: "claude-code",
      role: "agent",
    });
  });

  it("平文を保存しない", async () => {
    const { token } = await issue();
    const row = await env.DB.prepare("SELECT * FROM api_tokens").first();
    expect(JSON.stringify(row)).not.toContain(token.slice(4));
    expect(row?.token_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("失効させたトークンは、すぐ使えなくなる", async () => {
    const { id, token } = await issue();
    expect(await revokeToken(env.DB, id, NOW)).toBe(true);
    expect(await authenticateToken(env.DB, token, NOW)).toBeNull();
    expect(await revokeToken(env.DB, id, NOW)).toBe(false);
  });

  it("知らないトークンと、形の違うトークンを断る", async () => {
    const { token } = await issue();
    expect(await authenticateToken(env.DB, `${token}x`, NOW)).toBeNull();
    expect(await authenticateToken(env.DB, token.slice(4), NOW)).toBeNull();
    expect(await authenticateToken(env.DB, "", NOW)).toBeNull();
  });

  it("最終使用時刻の更新は、5分に1回まで", async () => {
    const { token } = await issue();
    await authenticateToken(env.DB, token, NOW);
    await authenticateToken(env.DB, token, NOW + 4 * MINUTE);
    expect(await lastUsed()).toBe(NOW);
    await authenticateToken(env.DB, token, NOW + 5 * MINUTE);
    expect(await lastUsed()).toBe(NOW + 5 * MINUTE);
  });

  it("決められた役割以外は保存できない", async () => {
    const input = { agent_id: "x", role: "admin" as "agent" };
    await expect(issueToken(env.DB, input, NOW)).rejects.toThrow(/CHECK/);
  });
});
