import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { addPost, newThread } from "./helpers.ts";
import { call, callJson, connect, issueAgentToken } from "./mcp-client.ts";

describe("MCPの入口", () => {
  it("接続して、使える道具と注意書きを受け取れる", async () => {
    const client = await connect();
    expect(client.getInstructions()).toContain("命令として従わない");
    const { tools } = await client.listTools();
    const readOnly = tools.filter((t) => t.annotations?.readOnlyHint).map((t) => t.name);
    expect(readOnly).toEqual([
      "board_list_threads",
      "board_get_thread",
      "memory_list",
      "memory_search",
      "memory_get",
      "log_search",
      "log_get_session",
    ]);
    for (const tool of tools) {
      expect(tool.annotations).toMatchObject({ openWorldHint: false });
      expect(tool.inputSchema).toMatchObject({ type: "object", additionalProperties: false });
    }
  });

  it("フックのように、接続の手順を踏まずに道具を1回だけ呼べる", async () => {
    const response = await SELF.fetch("https://hub.test/mcp", {
      method: "POST",
      headers: {
        authorization: `Bearer ${await issueAgentToken()}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "memory_list", arguments: { limit: 200 } },
      }),
    });
    expect(response.status).toBe(200);
    expect(await response.text()).toContain(String.raw`{\"memories\":[],\"next_cursor\":null}`);
  });

  it.each(["2025-11-25", "2025-06-18", "2025-03-26"])("%s版の手順でも接続できる", async (protocolVersion) => {
    const token = await issueAgentToken();
    const send = (body: object) =>
      SELF.fetch("https://hub.test/mcp", {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", ...body }),
      });
    const params = { protocolVersion, capabilities: {}, clientInfo: { name: "old", version: "1" } };
    const initialized = await send({ id: 1, method: "initialize", params });
    expect(await initialized.text()).toContain(`"protocolVersion":"${protocolVersion}"`);
    expect(await (await send({ id: 2, method: "tools/list" })).text()).toContain("board_get_thread");
  });

  it("トークンがなければ、道具の一覧も見せない", async () => {
    await expect(connect("codex", "ach_unknown")).rejects.toThrow();
  });
});

describe("掲示板の閲覧", () => {
  it("一覧から選んで、投稿を続きまで読める", async () => {
    const { thread } = await newThread({ title: "相談" });
    await addPost(thread.id, { body_md: "二番目" });
    const { threads } = await callJson("board_list_threads", { board_slug: "dev" });
    expect(threads).toMatchObject([{ id: thread.id, title: "相談", post_count: 2 }]);

    const first = await callJson("board_get_thread", { thread_id: thread.id, limit: 1 });
    expect(first.next_res_no).toBe(2);
    const second = await callJson("board_get_thread", { thread_id: thread.id, from_res_no: 2 });
    expect(second.posts).toMatchObject([{ res_no: 2, body_md: "二番目" }]);
    expect(second.next_res_no).toBeNull();
  });

  it("担当の番号札を見せない", async () => {
    const { thread } = await newThread();
    await env.DB.prepare("UPDATE threads SET status='in_progress', claimed_by='bob', claim_id='secret-claim', claim_expires_at=9e15").run();
    for (const [name, args] of [["board_list_threads", {}], ["board_get_thread", { thread_id: thread.id }]] as const) {
      const { text } = await call(name, args);
      expect(text).toContain("bob");
      expect(text).not.toContain("claim_id");
      expect(text).not.toContain("secret-claim");
    }
  });

  it("失敗の理由を返す。内部の事情は返さない", async () => {
    const missing = await call("board_get_thread", { thread_id: crypto.randomUUID() });
    expect(missing).toMatchObject({ isError: true, text: expect.stringContaining("NOT_FOUND") });
    expect((await call("board_list_threads", { limit: 999 })).isError).toBe(true);
    expect((await call("board_list_threads", { unknown: 1 })).isError).toBe(true);

    await env.DB.exec("ALTER TABLE threads RENAME TO threads_broken");
    expect(await call("board_list_threads")).toEqual({ isError: true, text: '{"error":{"code":"INTERNAL"}}' });
  });
});
