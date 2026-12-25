import { describe, expect, it } from "vitest";
import { buildMaterial, shorten } from "../src/material.ts";
import { log, thread } from "./fixtures.ts";

describe("推論に渡す材料", () => {
  it("短い番号を付け、本当のIDは文章に入れない", () => {
    const material = buildMaterial([log(1, "質問"), log(2, "答え")], [thread(1, ["相談", "返信"])]);
    expect([...material.refs]).toEqual([
      ["T1", { type: "thread", id: thread(1, []).id }],
      ["L1", { type: "log", id: log(1, "").id }],
      ["L2", { type: "log", id: log(2, "").id }],
    ]);
    expect(material.text).not.toContain(log(1, "").id);
    expect(material.text).toContain("返信");
  });

  it("誰の発言かを、AIの名前とモデルで示す", () => {
    const { text } = buildMaterial(
      [log(1, "質問"), log(2, "答え", { role: "assistant", model: "claude-opus-5-6" }), log(3, "前の答え", { role: "assistant" })],
      [],
    );
    const by = text.split("\n").map((item) => JSON.parse(item).by);
    expect(by).toEqual(["利用者", "Claude Code（claude-opus-5-6）", "Claude Code"]);
  });

  it("投稿を書いたAIも、名前とモデルで示す", () => {
    const { posts, ...rest } = thread(1, ["相談", "返信"]);
    const { text } = buildMaterial([], [{ ...rest, posts: [{ ...posts[0]!, model: "gpt-6-sol" }, posts[1]!] }]);
    expect(JSON.parse(text).posts.map((post: { by: string }) => post.by)).toEqual(["codex（gpt-6-sol）", "codex"]);
  });

  it("入りきらない分は材料にせず、処理済みにもしない", () => {
    const material = buildMaterial([1, 2, 3].map((n) => log(n, "あ".repeat(400))), [], { total: 1_100, item: 500 });
    expect(material.log_ids).toHaveLength(2);
    expect(material.refs.size).toBe(2);
  });

  it("1つだけで上限を超えても、短くして必ず進む", () => {
    const material = buildMaterial([log(1, "あ".repeat(5_000))], [], { total: 100, item: 1_000 });
    expect(material.log_ids).toHaveLength(1);
    expect(material.text.length).toBeLessThan(1_300);
  });

  it("長い発言は最初と最後を残す", () => {
    expect(shorten(`はじめ${"。".repeat(100)}おわり`, 20)).toMatch(/^はじめ[\s\S]*86文字を省略[\s\S]*おわり$/);
  });
});
