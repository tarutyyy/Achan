import type { Role } from "@agent-chan/shared";
import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { issueToken, revokeToken } from "../src/db/tokens.ts";
import { NOW } from "./helpers.ts";

const PATHS = { agent: "/mcp", curator: "/api/internal/x", ingest: "/api/ingest/x" };
const issue = (role: Role) => issueToken(env.DB, { agent_id: "x", role }, NOW);
const request = async (path: string, authorization?: string) => {
  const headers = authorization ? { authorization } : {};
  return (await SELF.fetch(`https://hub.test${path}`, { method: "POST", headers })).status;
};

describe("固定トークンでの認証", () => {
  it("自分の役割の経路だけに入れる", async () => {
    for (const role of ["agent", "reviewer", "curator", "ingest"] as const) {
      const { token } = await issue(role);
      for (const [allowed, path] of Object.entries(PATHS)) {
        const status = await request(path, `Bearer ${token}`);
        if (allowed === role || (allowed === "agent" && role === "reviewer")) expect([401, 403]).not.toContain(status);
        else expect(status).toBe(403);
      }
    }
  });

  it("トークンがない、違う、失効している、形が違うときは401", async () => {
    const { id, token } = await issue("agent");
    await revokeToken(env.DB, id, NOW);
    for (const value of [undefined, "Bearer ach_unknown", `Bearer ${token}`, `Basic ${token}`, token]) {
      for (const path of Object.values(PATHS)) expect(await request(path, value)).toBe(401);
    }
  });

  it("URLに書いたトークンは使えない", async () => {
    const { token } = await issue("agent");
    expect(await request(`/mcp?token=${token}&access_token=${token}`)).toBe(401);
  });

  it("経路の書き方を変えても、確認を避けられない", async () => {
    for (const path of ["/api/internal", "/api/internal/", "/api//internal/x", "/API/internal/x", "/mcp/", "/api/%69nternal/x"]) {
      expect([401, 403, 404]).toContain(await request(path));
    }
  });
});
