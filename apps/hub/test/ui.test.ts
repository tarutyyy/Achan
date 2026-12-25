import { proposalInput } from "@agent-chan/shared";
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { recordHeartbeat } from "../src/db/logs.ts";
import { approveProposal, submitProposal } from "../src/db/proposals.ts";
import { renderMarkdown } from "../src/ui/markdown.ts";
import { api, addLogs, addPost, newThread, NOW } from "./helpers.ts";
import { open } from "./ui-client.ts";

const ATTACK = `<script>alert(1)</script> <img src=x onerror=alert(1)> [押す](javascript:alert(1)) ![絵](https://evil.example/?x=1) "><svg onload=alert(1)>`;
const addArticle = async (extra: object = {}) => {
  const content = { title: "D1の決まり", body_md: "上限は**100個**", tags: ["infra"] };
  const input = proposalInput.parse({
    action: "create",
    target_slug: "infra/d1",
    ...("action" in extra ? {} : content),
    rationale: "理由",
    source_refs: [{ type: "agent", id: "alice" }],
    ...extra,
  });
  const { proposal } = await submitProposal(env.DB, input, { agent_id: "alice" }, NOW);
  return approveProposal(env.DB, proposal.id, "owner", NOW);
};
const expectSafe = (html: string) => {
  expect(html).not.toMatch(/<script|<img|<svg|<iframe|href="javascript:/i);
  // 属性として効く onerror= などがないこと。文字として見えるのはよい
  expect(html.replace(/&lt;[\s\S]*?&gt;/g, "")).not.toMatch(/<[^>]*\son\w+=/i);
};

describe("本文の表示", () => {
  it("埋め込まれた命令や外部の画像を動かさない", () => {
    const html = renderMarkdown(ATTACK);
    expectSafe(html);
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("[画像: 絵]");
  });

  it.each(["javascript:alert(1)", "JaVaScRiPt:alert(1)", "vbscript:x", "data:text/html,<script>x</script>", "&#106;avascript:x"])(
    "危険なリンクを作らない: %s",
    (url) => {
      expect(renderMarkdown(`[a](${url}) <${url}> ![b](${url})`)).not.toMatch(/href="\s*(?!http)/i);
    },
  );

  it("普通の書式とリンクは表示する", () => {
    const html = renderMarkdown("# 題\n\n- **太字** `code`\n\nhttps://example.com");
    expect(html).toContain("<strong>太字</strong>");
    expect(html).toContain('<a href="https://example.com" rel="noopener noreferrer nofollow">');
  });

  it("[[slug]] を記事へのリンクにする", () => {
    const html = renderMarkdown("- 関連: [[agent-chan/curator]]と[[user/style]]");
    expect(html).toContain('<a href="/wiki/agent-chan/curator" rel="noopener noreferrer nofollow">agent-chan/curator</a>と');
    expect(html).toContain('href="/wiki/user/style"');
  });

  it.each(["[[javascript:alert(1)]]", "[[//example.com]]", "[[../logs]]", "[[A b]]", "[[]]", "`[[infra/d1]]`"])(
    "記事の名前でなければ、記事へのリンクにしない: %s",
    (source) => {
      const html = renderMarkdown(source);
      expect(html).not.toContain('href="/wiki/');
      expect(html.replace(/<[^>]+>/g, "")).toContain(source.replaceAll("`", ""));
    },
  );
});

describe("管理画面", () => {
  it("どの画面でも、題名や名前に埋め込まれた命令が動かない", async () => {
    const { thread } = await newThread({ title: ATTACK, body_md: ATTACK }, NOW, ATTACK);
    await addArticle({ title: ATTACK, body_md: ATTACK, tags: ['"><script>'], rationale: ATTACK });
    await addLogs([ATTACK], { session_title: ATTACK, session_id: ATTACK });
    for (const path of [
      "/",
      "/b/dev",
      `/t/${thread.id}`,
      "/wiki",
      "/wiki/infra/d1",
      `/wiki?q=${encodeURIComponent(ATTACK.slice(0, 40))}`,
      "/logs",
      `/logs?q=${encodeURIComponent("<script>alert(1)</script>")}`,
      `/logs/claude_code/${encodeURIComponent(ATTACK)}`,
    ]) {
      const { status, text } = await open(path);
      expect(status, path).toBe(200);
      expect(text).toMatch(/^<!doctype html>/i);
      expectSafe(text);
    }
  });

  it("板からスレッドを開き、51件すべての投稿を読める", async () => {
    const { thread } = await newThread({ title: "設計の相談" });
    for (let i = 0; i < 49; i++) await addPost(thread.id, { reply_to_res_no: 1 });
    expect((await open("/b/dev")).text).toContain("設計の相談");
    const { text } = await open(`/t/${thread.id}`);
    expect(text).toContain('id="r50"');
    expect(text).toContain('href="#r1"');
  });

  it("投稿に、AIの名前とモデルを出す", async () => {
    const { thread } = await newThread({ model: ATTACK.slice(0, 100) });
    await addPost(thread.id, { model: "gpt-6-sol" }, "codex");
    await addPost(thread.id, {}, "codex");
    const { text } = await open(`/t/${thread.id}`);
    expectSafe(text);
    expect(text).toContain("<b>codex（gpt-6-sol）</b>");
    expect(text).toContain("<b>codex</b>");
  });

  it("Wikiを検索して記事と履歴を読める。削除後も履歴は残る", async () => {
    await addArticle();
    expect((await open("/wiki?q=D1")).text).toContain("/wiki/infra/d1");
    expect((await open("/wiki/infra/d1")).text).toContain("<strong>100個</strong>");
    await addArticle({ action: "delete", base_version: 1 });
    expect((await open("/wiki/infra/d1")).text).toContain("削除されています");
  });

  it("会話を一覧と検索から開ける。AIが書いた記録は見分けられる", async () => {
    await addLogs(["データベースの話", "回答"], { session_title: "相談" });
    await addLogs(["データベースの要点"], { session_id: "s2", source: "mcp", platform: "codex" });
    const list = (await open("/logs")).text;
    expect(list).toContain("/logs/claude_code/s1");
    expect(list.match(/AIが書いた記録/g)).toHaveLength(1);
    expect((await open("/logs?platform=codex")).text).not.toContain("/logs/claude_code/s1");
    expect((await open("/logs?q=データベース")).text).toContain("/logs/claude_code/s1?from_turn=0");
    expect((await open("/logs?q=設計")).text).toContain("3文字以上");
    expect((await open("/logs/claude_code/s1")).text).toContain("データベースの話");
  });

  it("AIの発言には、サービスの名前とモデルを出す。自分の発言には出さない", async () => {
    await addLogs(["データベースの質問", "データベースの回答"], { model: "claude-opus-5-6" });
    await addLogs(["前の質問", "前の回答"], { session_id: "s2" });
    const { text } = await open("/logs/claude_code/s1");
    expect(text.match(/Claude Code（claude-opus-5-6）/g)).toHaveLength(1);
    expect(text).toContain("<b>自分</b>");
    expect((await open("/logs?q=データベースの回答")).text).toContain("Claude Code（claude-opus-5-6）");
    expect((await open("/logs/claude_code/s2")).text).toContain("<b>Claude Code</b>");
  });

  it("会話の一覧を続きまで漏れなく読める", async () => {
    for (let i = 0; i < 32; i++) await addLogs(["x"], { session_id: `会話${i}` });
    const first = (await open("/logs")).text;
    const next = /href="(\/logs\?[^"]*before=[^"]*)"/.exec(first)![1]!.replaceAll("&amp;", "&");
    const found = (first + (await open(next)).text).match(/href="\/logs\/claude_code\/[^"]+"/g);
    expect(new Set(found).size).toBe(32);
  });

  describe("記録が止まっていないか", () => {
    const HOUR = 60 * 60_000;
    const beat = (ago: number, error_code?: string) =>
      recordHeartbeat(
        env.DB,
        "pc",
        { platform: "claude_code", version: "1", ...(error_code && { error_code }) },
        Date.now() - ago,
      );
    const used = (agent: string, ago: number) =>
      env.DB.prepare(
        `INSERT INTO api_tokens (id, agent_id, role, token_hash, created_at, last_used_at)
         VALUES (?1, ?2, 'agent', ?1, 0, ?3)`,
      )
        .bind(crypto.randomUUID(), agent, Date.now() - ago)
        .run();
    const warned = async () => (await open("/")).text.includes("止まっているかも");

    it("Claude Codeを使ったのに記録が来なければ知らせる", async () => {
      await beat(5 * HOUR);
      expect(await warned()).toBe(false);
      await used("codex", 2 * HOUR);
      expect(await warned()).toBe(false);
      await used("claude-code", 2 * HOUR);
      expect(await warned()).toBe(true);
      await beat(0);
      expect(await warned()).toBe(false);
    });

    it("使い始めた直後と、しばらく使っていない間は知らせない", async () => {
      await beat(50 * HOUR);
      await used("claude-code", 0.1 * HOUR);
      expect(await warned()).toBe(false);
      await beat(8 * 24 * HOUR);
      expect(await warned()).toBe(true);
    });

    it("失敗の報告は、理由を付けて知らせる", async () => {
      await beat(0, "TRANSCRIPT_FORMAT");
      expect((await open("/")).text).toContain("形式が変わった");
      await beat(0, "HTTP_503");
      expect((await open("/logs")).text).toContain("HTTP_503");
    });

    it("編纂係の失敗と、2日続けて動いていないことも知らせる", async () => {
      expect((await api("ingest", "POST", "/api/internal/heartbeat", { version: "1" })).status).toBe(403);
      const report = (body: object) => api("curator", "POST", "/api/internal/heartbeat", { version: "1", ...body });
      expect((await report({ error_code: "LOGIN_REQUIRED" })).status).toBe(200);
      expect((await open("/")).text).toContain("ログインが切れています");
      await report({});
      expect((await open("/")).text).not.toContain("編纂係");
      expect((await open("/logs")).text).toContain("編纂係");
      await env.DB.prepare("UPDATE ingest_status SET last_seen_at = ?1").bind(Date.now() - 51 * HOUR).run();
      expect((await open("/")).text).toContain("編纂係の確認が必要です");
    });

    it("ログの画面には、いつも最後の連絡を出す", async () => {
      expect((await open("/logs")).text).toContain("まだ動いていません");
      await beat(0);
      expect((await open("/logs")).text).toContain("最後の連絡");
    });
  });

  it("根拠から元の場所へ移れる", async () => {
    const { thread, post } = await newThread();
    expect((await open(`/ref/post/${post.id}`)).headers.get("location")).toBe(`/t/${thread.id}#r1`);
    await addLogs(["x"]);
    const id = await env.DB.prepare("SELECT id FROM interaction_logs").first("id");
    expect((await open(`/ref/log/${id}`)).headers.get("location")).toBe("/logs/claude_code/s1?from_turn=0");
  });

  it("ないものは404、おかしな指定は400で、画面として返す", async () => {
    for (const [path, status] of [
      ["/t/x", 400],
      [`/t/${crypto.randomUUID()}`, 404],
      ["/b/none", 404],
      ["/wiki/none", 404],
      ["/logs/codex/none", 404],
      ["/ref/log/none", 404],
      ["/none", 404],
      ["/logs/codex/x?from_turn=abc", 400],
    ] as const) {
      const response = await open(path);
      expect(response.status, path).toBe(status);
      expect(response.text).toContain("掲示板に戻る");
    }
  });
});
