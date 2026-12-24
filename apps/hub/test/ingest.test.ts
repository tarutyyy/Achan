import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { sha256Hex } from "../src/db/util.ts";
import { addLogs, api, count } from "./helpers.ts";

const post = (path: string, body: unknown) => api("ingest", "POST", `/api/ingest${path}`, body);
const logs = async (contents: string[], extra: object = {}) => ({
  platform: "claude_code",
  source: "hook",
  session_id: "s1",
  messages: await Promise.all(
    contents.map(async (content, turn_index) => ({
      message_key: `m${turn_index}`,
      content_hash: await sha256Hex(content),
      turn_index,
      role: "user",
      content,
    })),
  ),
  ...extra,
});

describe("会話を受け取る窓口", () => {
  it("保存した件数を返し、送り直しても増えない", async () => {
    const body = await logs(["質問", "続き"]);
    expect(await post("/logs", body)).toEqual({
      status: 200,
      body: { inserted_count: 2, skipped_count: 0, excluded_count: 0 },
    });
    expect((await post("/logs", body)).body).toMatchObject({ inserted_count: 0, skipped_count: 2 });
  });

  it("除外した会話は、あとから届いても保存しない", async () => {
    expect((await post("/exclusions", { platform: "claude_code", session_id: "s1" })).status).toBe(200);
    expect((await post("/logs", await logs(["秘密"]))).body).toMatchObject({ excluded_count: 1 });
    expect(await count("interaction_logs")).toBe(0);
  });

  it("送信専用の権限では、記録を読み出せない", async () => {
    await addLogs(["読まれたくない会話"]);
    for (const path of ["/api/ingest/logs", "/api/ingest/exclusions", "/api/internal/unprocessed-logs", "/mcp"]) {
      const { status, body } = await api("ingest", "GET", path);
      expect([403, 404], path).toContain(status);
      expect(JSON.stringify(body)).not.toContain("読まれたくない");
    }
  });

  it("AIが書いた記録(mcp)や、決まりに合わない内容は受け付けない", async () => {
    for (const body of [
      await logs(["x"], { source: "mcp" }),
      await logs(["x"], { platform: "unknown" }),
      await logs(["x"], { agent_id: "other" }),
      await logs(Array.from({ length: 51 }, (_, i) => `${i}`)),
      { ...(await logs(["x"])), messages: [] },
      "{壊れたJSON",
    ]) {
      expect(await post("/logs", body)).toMatchObject({ status: 400, body: { error: { code: "INVALID_INPUT" } } });
    }
    expect(await count("interaction_logs")).toBe(0);
  });

  it("4MBを超える送信を断る", async () => {
    expect((await post("/logs", "x".repeat(4 * 1024 * 1024 + 1))).status).toBe(413);
  });

  it("稼働の報告を残し、失敗しても最後に成功した時刻は消えない", async () => {
    const row = () => env.DB.prepare("SELECT * FROM ingest_status").first<Record<string, unknown>>();
    await post("/heartbeat", { platform: "claude_code", version: "1" });
    const success = (await row())?.last_success_at;
    expect(success).toBeTypeOf("number");
    await post("/heartbeat", { platform: "claude_code", version: "2", error_code: "NETWORK" });
    expect(await row()).toMatchObject({ agent_id: "ingest-1", version: "2", error_code: "NETWORK", last_success_at: success });
    await post("/heartbeat", { platform: "claude_code", version: "2" });
    expect((await row())?.error_code).toBeNull();
  });
});
