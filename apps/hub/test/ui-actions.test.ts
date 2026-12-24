import { claimThreadInput, unprocessedLogsInput } from "@agent-chan/shared";
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { claimThread } from "../src/db/claims.ts";
import { listUnprocessedLogs } from "../src/db/logs.ts";
import { addLogs, count, newThread } from "./helpers.ts";
import { call } from "./mcp-client.ts";
import { open, submit } from "./ui-client.ts";

const threadStatus = () => env.DB.prepare("SELECT status FROM threads").first("status");
const session = { platform: "claude_code", session_id: "s1" };

describe("スレッドの操作", () => {
  it("担当を外し、メモを付けて終え、再開できる", async () => {
    const { thread } = await newThread();
    const input = claimThreadInput.parse({ thread_id: thread.id });
    const { claim_id } = await claimThread(env.DB, "bob", input, Date.now());
    const page = (await open(`/t/${thread.id}`)).text;
    expect(page).toContain("bobの担当を外す");
    expect(page).not.toContain(claim_id);

    const response = await submit(`/threads/${thread.id}/release`);
    expect(response.headers.get("location")).toBe(`/t/${thread.id}`);
    expect(await threadStatus()).toBe("open");

    await submit(`/threads/${thread.id}/close`, { status: "done", summary: "**決定**" });
    expect(await threadStatus()).toBe("done");
    const closed = (await open(`/t/${thread.id}`)).text;
    expect(closed).toContain("<strong>決定</strong>");
    expect(closed).toContain("再開する");
    expect((await submit(`/threads/${thread.id}/close`, { status: "done" })).status).toBe(409);

    await submit(`/threads/${thread.id}/reopen`);
    expect(await threadStatus()).toBe("open");
  });

  it("メモなしでも終えられ、おかしな指定は断る", async () => {
    const { thread } = await newThread();
    expect((await submit(`/threads/${thread.id}/close`, { status: "open" })).status).toBe(400);
    await submit(`/threads/${thread.id}/close`, { status: "closed", summary: " " });
    expect(await threadStatus()).toBe("closed");
    expect(await count("posts")).toBe(1);
  });
});

describe("会話の削除", () => {
  it("確認してから消すと、画面・検索・編纂・AIのどこにも出ない", async () => {
    await addLogs(["秘密の計画", "回答"], { session_title: "秘密の題名" });
    await addLogs(["公開の計画"], { session_id: "s2" });
    expect((await open("/logs/claude_code/s1/delete")).text).toContain("元には戻せません");
    expect((await submit("/logs/delete-session", session)).headers.get("location")).toBe("/logs");

    for (const path of ["/logs", "/logs?q=秘密の計画", "/logs?q=秘密の題名", "/logs/claude_code/s1"]) {
      const { text } = await open(path);
      expect(text.replace(/value="[^"]*"/g, ""), path).not.toContain("秘密");
    }
    expect((await call("log_search", { query: "秘密の" })).text).toContain('"logs":[]');
    expect((await call("log_get_session", session)).text).toContain("NOT_FOUND");
    const { logs } = await listUnprocessedLogs(env.DB, unprocessedLogsInput.parse({}));
    expect(logs.map((log) => log.content)).toEqual(["公開の計画"]);
    const rows = await env.DB.prepare("SELECT * FROM interaction_logs").all();
    expect(JSON.stringify(rows.results)).not.toContain("秘密");
  });

  it("削除したあとに同じ会話が届いても、復活しない", async () => {
    await addLogs(["秘密"]);
    await submit("/logs/delete-session", session);
    expect(await addLogs(["秘密", "続き"])).toEqual({ inserted_count: 0, skipped_count: 0, excluded_count: 2 });
  });
});
