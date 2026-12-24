import { ingestLogsInput } from "@agent-chan/shared";
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { appendLogs, excludeSession } from "../src/db/logs.ts";
import { addLogs, count, NOW } from "./helpers.ts";

const contents = async () =>
  (await env.DB.prepare("SELECT content FROM interaction_logs ORDER BY seq").all<{ content: string }>()).results.map(
    (r) => r.content,
  );

describe("対話ログの保存", () => {
  it("同じ会話を2回送っても重複せず、続きだけが増える", async () => {
    expect(await addLogs(["質問", "回答"])).toEqual({ inserted_count: 2, skipped_count: 0, excluded_count: 0 });
    expect(await addLogs(["質問", "回答"])).toEqual({ inserted_count: 0, skipped_count: 2, excluded_count: 0 });
    expect(await addLogs(["質問", "回答", "追加"])).toMatchObject({ inserted_count: 1, skipped_count: 2 });
    expect(await contents()).toEqual(["質問", "回答", "追加"]);
  });

  it("同時に送っても重複しない", async () => {
    await Promise.all(Array.from({ length: 5 }, () => addLogs(["質問", "回答"])));
    expect(await count("interaction_logs")).toBe(2);
  });

  it("別の経路で保存済みの発言は飛ばす", async () => {
    await addLogs(["質問", "回答"], { platform: "chatgpt_web", source: "import" });
    const again = await addLogs(["質問(表記違い)", "回答", "続き"], { platform: "chatgpt_web", source: "hook" });
    expect(again).toMatchObject({ inserted_count: 1, skipped_count: 2 });
    expect(await contents()).toEqual(["質問", "回答", "続き"]);
  });

  it("同じ経路で内容が変わったら、新しい版として残す", async () => {
    await addLogs(["途中まで"]);
    expect(await addLogs(["途中まで、そして最後まで"])).toMatchObject({ inserted_count: 1 });
    expect(await count("interaction_logs")).toBe(2);
  });

  it("別のサービスや別の会話の、同じ番号の発言とは混ざらない", async () => {
    await addLogs(["同じ"]);
    expect(await addLogs(["同じ"], { session_id: "s2" })).toMatchObject({ inserted_count: 1 });
    expect(await addLogs(["同じ"], { platform: "codex" })).toMatchObject({ inserted_count: 1 });
  });

  it("除外した会話は保存しない。ほかの会話には影響しない", async () => {
    await excludeSession(env.DB, { platform: "claude_code", session_id: "s1" }, NOW);
    await excludeSession(env.DB, { platform: "claude_code", session_id: "s1" }, NOW);
    expect(await addLogs(["秘密", "回答"])).toEqual({ inserted_count: 0, skipped_count: 0, excluded_count: 2 });
    expect(await addLogs(["公開"], { session_id: "s2" })).toMatchObject({ inserted_count: 1 });
    expect(await contents()).toEqual(["公開"]);
  });

  it("上限いっぱいの長い発言を、分割しても欠けずに残す", async () => {
    const parts = ["あ".repeat(200_000), "い".repeat(200_000)];
    const input = ingestLogsInput.parse({
      platform: "claude_code",
      source: "hook",
      session_id: "s1",
      messages: parts.map((content, part_index) => ({
        message_key: "m",
        content_hash: "0".repeat(64),
        part_index,
        part_count: 2,
        turn_index: 0,
        role: "assistant",
        content,
      })),
    });
    expect(await appendLogs(env.DB, input, NOW)).toMatchObject({ inserted_count: 2 });
    expect((await contents()).join("")).toBe(parts.join(""));
  });

  it("本文とハッシュが合わなければ、1件も保存しない", async () => {
    const input = ingestLogsInput.parse({
      platform: "claude_code",
      source: "hook",
      session_id: "s1",
      messages: [{ message_key: "m", content_hash: "0".repeat(64), turn_index: 0, role: "user", content: "x" }],
    });
    await expect(appendLogs(env.DB, input, NOW)).rejects.toMatchObject({ code: "INVALID_INPUT" });
    expect(await count("interaction_logs")).toBe(0);
  });
});
