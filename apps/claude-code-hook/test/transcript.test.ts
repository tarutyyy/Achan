import { appendFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readTranscript, START } from "../src/transcript.ts";
import { assistant, line, queued, user } from "./lines.ts";

let dir: string;
let path: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "achan-hook-"));
  path = join(dir, "s1.jsonl");
});
afterEach(() => rm(dir, { recursive: true }));

const read = async (lines: string[], from = START) => {
  await writeFile(path, lines.join(""));
  return readTranscript(path, "s1", from);
};
const texts = (result: Awaited<ReturnType<typeof read>>) => result.utterances.map((u) => u.text);

describe("会話の読み取り", () => {
  it("利用者とAIの発言だけを、順番と時刻を付けて取り出す", async () => {
    const result = await read([
      line({ type: "mode", mode: "normal" }),
      user("質問", { uuid: "u1" }),
      assistant([{ type: "thinking", thinking: "考え中" }]),
      assistant([{ type: "text", text: "調べます" }], { uuid: "a1" }),
      assistant([{ type: "tool_use", name: "Bash", input: {} }]),
      user([{ type: "tool_result", content: "秘密の実行結果" }]),
      assistant([{ type: "text", text: "答え" }]),
    ]);
    expect(texts(result)).toEqual(["質問", "調べます", "答え"]);
    expect(result.utterances.map((u) => u.turn)).toEqual([0, 1, 2]);
    expect(result.utterances[0]).toMatchObject({ key: "u1", role: "user", at: Date.parse("2026-12-24T00:00:00Z") });
    expect(result.utterances[1]).toMatchObject({ key: "a1", role: "assistant" });
    expect(result.unreadable).toBe(0);
  });

  it("AIの発言にモデル名を付ける。Claude Code自身が作った発言には付けない", async () => {
    const say = (text: string, model: unknown) =>
      line({ type: "assistant", uuid: text, sessionId: "s1", message: { model, content: [{ type: "text", text }] } });
    const { utterances } = await read([
      user("質問"),
      say("答え", "claude-opus-5-6"),
      say("エラー", "<synthetic>"),
      say("長い", "a".repeat(101)),
    ]);
    expect(utterances.map((u) => u.model)).toEqual([undefined, "claude-opus-5-6", undefined, undefined]);
  });

  it("AIの作業中に送った発言も取り出す", async () => {
    const result = await read([
      user("はじめて"),
      queued("やっぱり、こっちで"),
      queued("終わりました", { commandMode: "task-notification", origin: { kind: "task-notification" } }),
      queued("別のAIの報告", { origin: { kind: "peer" } }),
    ]);
    expect(texts(result)).toEqual(["はじめて", "やっぱり、こっちで"]);
  });

  it("利用者が書いていないものは除く", async () => {
    const result = await read([
      user("自動の説明", { isMeta: true }),
      user("ここまでの要約", { isCompactSummary: true }),
      user("サブエージェントへの指示", { isSidechain: true }),
      user("通知", { origin: { kind: "task-notification" } }),
      user("<local-command-stdout>結果</local-command-stdout>"),
      user("[Request interrupted by user]"),
      user("<system-reminder>\n内部の注意\n</system-reminder>\n本当の発言"),
      user("<command-name>/review</command-name>\n<command-args>12 を見て</command-args>"),
      user([{ type: "image", source: {} }, { type: "text", text: "この画面" }]),
    ]);
    expect(texts(result)).toEqual(["本当の発言", "/review 12 を見て", "[画像]\n\nこの画面"]);
  });

  it("引き継いだ会話に入っている、元の会話の発言は除く", async () => {
    const result = await read([user("元の発言", { sessionId: "old" }), user("新しい発言")]);
    expect(texts(result)).toEqual(["新しい発言"]);
  });

  it("続きから読み、番号も続きになる。書きかけの行は次に回す", async () => {
    const last = assistant([{ type: "text", text: "日本語の答え" }]);
    const first = await read([user("質問"), last.slice(0, 40)]);
    expect(texts(first)).toEqual(["質問"]);

    await appendFile(path, last.slice(40));
    const second = await readTranscript(path, "s1", first.position);
    expect(second.utterances).toMatchObject([{ text: "日本語の答え", turn: 1 }]);
    expect((await readTranscript(path, "s1", second.position)).utterances).toEqual([]);
  });

  it("どの発言の後から読み直しても、残りが欠けない", async () => {
    const lines = Array.from({ length: 300 }, (_, i) =>
      i % 2 ? assistant([{ type: "text", text: `答え${i}` }]) : user(`質問${i}`),
    );
    const all = (await read(lines)).utterances;
    expect(all).toHaveLength(300);
    for (const index of [0, 1, 150, 298]) {
      const rest = await readTranscript(path, "s1", all[index]!.next);
      expect(rest.utterances).toEqual(all.slice(index + 1));
    }
  });

  it("ファイルが作り直されて短くなったら、最初から読む", async () => {
    const before = await read([user("長い発言".repeat(50))]);
    expect(texts(await read([user("短い")], before.position))).toEqual(["短い"]);
  });

  it("題名は付いているものを優先し、なければ最初の発言から作る", async () => {
    expect((await read([user("D1の上限は？\n詳しく")])).position.title).toBe("D1の上限は？");
    const titled = [user("質問"), line({ type: "ai-title", aiTitle: "D1の相談" })];
    expect((await read(titled)).position.title).toBe("D1の相談");
  });

  it("題名の切れ目にある鍵も、先頭が残らない", async () => {
    const key = "sk-test-1234567890abcdefghijklmn";
    for (let pad = 20; pad < 60; pad++) {
      const { position } = await read([user(`${"あ".repeat(pad)} api_key=${key}`)]);
      expect(position.title).not.toContain("sk-t");
    }
  });

  it("壊れた行は飛ばし、形が想定と違う発言は数える", async () => {
    const broken = await read(["{壊れた行\n", "\n", user("読める")]);
    expect(texts(broken)).toEqual(["読める"]);
    expect(broken.unreadable).toBe(0);

    const changed = await read([line({ type: "user", message: "形が違う" }), user("読める")]);
    expect(texts(changed)).toEqual(["読める"]);
    expect(changed.unreadable).toBe(1);
  });
});
