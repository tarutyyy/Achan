import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { excludeSession } from "../src/db/logs.ts";
import { addLogs, count, NOW, uniqueKey } from "./helpers.ts";
import { call, callJson } from "./mcp-client.ts";

const message = (turn_index: number, content: string, extra: object = {}) => ({
  turn_index,
  role: turn_index % 2 === 0 ? "user" : "assistant",
  content,
  ...extra,
});
const input = (messages: object[], extra: object = {}) => ({
  platform: "chatgpt_web",
  messages,
  idempotency_key: uniqueKey(),
  ...extra,
});
const session = { platform: "claude_code", session_id: "s1" };
type Message = { turn_index: number; content: string; truncated: boolean };

describe("MCPからの対話ログの記録", () => {
  it("伏せ字のうえで保存し、あとから検索して読める", async () => {
    const secret = `ghp_${"a1B2c3D4e5".repeat(4)}`;
    const { session_id, inserted_count } = await callJson(
      "log_append",
      input([message(0, `データベースの鍵は ${secret} です`), message(1, "回答")], { session_title: `題 ${secret}` }),
    );
    expect(inserted_count).toBe(2);
    const { logs } = await callJson("log_search", { query: "データベース" });
    expect(logs).toMatchObject([{ session_id, source: "mcp", platform: "chatgpt_web" }]);
    const read = await callJson("log_get_session", { platform: "chatgpt_web", session_id });
    expect(read.messages.map((m: Message) => m.turn_index)).toEqual([0, 1]);
    const stored = await env.DB.prepare("SELECT * FROM interaction_logs").all();
    expect(JSON.stringify([stored.results, logs, read])).not.toContain(secret);
  });

  it("AIの発言のモデル名を残す。利用者の発言には付けない", async () => {
    const messages = [message(0, "質問です", { model: "x" }), message(1, "回答です", { model: "gpt-6-sol" })];
    const { session_id } = await callJson("log_append", input(messages));
    const read = await callJson("log_get_session", { platform: "chatgpt_web", session_id });
    expect(read.messages.map((m: { model: string | null }) => m.model)).toEqual([null, "gpt-6-sol"]);
    expect((await callJson("log_search", { query: "回答です" })).logs).toMatchObject([{ model: "gpt-6-sol" }]);
  });

  it("送り直しても増えず、続きも書ける", async () => {
    const first = input([message(0, "質問"), message(1, "回答")]);
    const { session_id } = await callJson("log_append", first);
    expect(await callJson("log_append", first)).toMatchObject({ session_id, inserted_count: 0, skipped_count: 2 });
    await callJson("log_append", input([message(2, "続き")], { session_id }));
    expect((await callJson("log_get_session", { platform: "chatgpt_web", session_id })).messages).toHaveLength(3);
  });

  it("ほかのAIの記録や、全文記録の会話には書き足せない", async () => {
    await addLogs(["質問"]);
    const { session_id } = await callJson("log_append", input([message(0, "質問")]), "a-b");
    for (const [agent, target] of [["bob", session_id], ["a", session_id], ["bob", "s1"], ["bob", "mcp-bob-x"]] as const) {
      const result = await call("log_append", input([message(5, "偽")], { session_id: target, platform: "claude_code" }), agent);
      expect(result.text).toContain("NOT_ALLOWED");
    }
    expect(await count("interaction_logs")).toBe(2);
  });

  it("同じ順番の発言が2つあれば断る。区別すれば両方残る", async () => {
    expect((await call("log_append", input([message(0, "A"), message(0, "B")]))).text).toContain("INVALID_INPUT");
    const keyed = [message(0, "A", { message_key: "x" }), message(0, "B", { message_key: "y" })];
    expect(await callJson("log_append", input(keyed))).toMatchObject({ inserted_count: 2 });
  });

  it("除外した会話は記録しない", async () => {
    const { session_id } = await callJson("log_append", input([message(0, "A")]));
    await excludeSession(env.DB, { platform: "chatgpt_web", session_id }, NOW);
    expect(await callJson("log_append", input([message(1, "B")], { session_id }))).toMatchObject({ excluded_count: 1 });
  });
});

describe("会話の閲覧", () => {
  it("長い会話を、切れ目で欠けたり重なったりせずに最後まで読める", async () => {
    const contents = ["短い", "𠮷😀".repeat(15_000), "中くらい".repeat(3_000), ...Array.from({ length: 8 }, (_, i) => `発言${i}`)];
    await addLogs(contents);
    const joined: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await callJson("log_get_session", { ...session, limit: 5, ...(cursor && { cursor }) });
      const size = page.messages.reduce((n: number, m: Message) => n + [...m.content].length, 0);
      expect(size).toBeLessThanOrEqual(20_000);
      for (const m of page.messages as Message[]) joined[m.turn_index] = (joined[m.turn_index] ?? "") + m.content;
      cursor = page.next_cursor ?? undefined;
    } while (cursor && ++pages < 20);
    expect(joined).toEqual(contents);
  });

  it("書き直された発言は新しい版だけを、消した発言は返さない", async () => {
    await addLogs(["途中"]);
    await addLogs(["完成", "回答"]);
    expect((await callJson("log_get_session", session)).messages.map((m: Message) => m.content)).toEqual(["完成", "回答"]);
    expect((await callJson("log_get_session", { ...session, from_turn: 1 })).messages).toHaveLength(1);
    await env.DB.prepare("UPDATE interaction_logs SET content = ''").run();
    expect((await call("log_get_session", session)).text).toContain("NOT_FOUND");
    expect((await call("log_search", { query: "完成した" })).text).toContain('"logs":[]');
  });

  it("壊れたcursorと、ない会話を断る", async () => {
    await addLogs(["x"]);
    expect((await call("log_get_session", { ...session, cursor: "0:x" })).text).toContain("INVALID_CURSOR");
    expect((await call("log_get_session", { ...session, session_id: "none" })).text).toContain("NOT_FOUND");
  });
});
