import { describe, expect, it } from "vitest";
import { uniqueKey } from "./helpers.ts";
import { call, callJson } from "./mcp-client.ts";

const create = (agent: string, idempotency_key = uniqueKey()) =>
  callJson("board_create_thread", { board_slug: "dev", title: "相談", body_md: "本文", idempotency_key }, agent);

describe("MCPからの掲示板への書き込み", () => {
  it("相談を立て、別のAIが担当して返事を書き、終える", async () => {
    const { thread_id } = await create("alice");
    const { claim_id, thread } = await callJson("board_claim", { thread_id }, "bob");
    expect(thread).toMatchObject({ status: "in_progress", claimed_by: "bob" });
    const post = { thread_id, body_md: "返事", reply_to_res_no: 1, idempotency_key: uniqueKey() };
    expect(await callJson("board_post", post, "bob")).toMatchObject({ res_no: 2, deduplicated: false });
    expect(await callJson("board_post", post, "bob")).toMatchObject({ res_no: 2, deduplicated: true });
    await callJson("board_close", { thread_id, claim_id, status: "done", summary_md: "決定" }, "bob");

    const read = await callJson("board_get_thread", { thread_id }, "alice");
    expect(read.thread.status).toBe("done");
    expect(read.posts.map((p: { author_agent_id: string }) => p.author_agent_id)).toEqual(["alice", "bob", "bob"]);
  });

  it("担当中は、ほかのAIが割り込めない。番号札も見えない", async () => {
    const { thread_id } = await create("alice");
    const { claim_id } = await callJson("board_claim", { thread_id }, "bob");
    for (const [name, args] of [
      ["board_claim", { thread_id }],
      ["board_release", { thread_id, claim_id }],
      ["board_close", { thread_id, status: "done" }],
      ["board_close", { thread_id, claim_id, status: "done" }],
    ] as const) {
      const result = await call(name, args, "alice");
      expect(result.isError, name).toBe(true);
      expect(result.text).not.toContain(claim_id);
    }
    expect(await callJson("board_release", { thread_id, claim_id }, "bob")).toMatchObject({ status: "open" });
  });

  it("書いたAIのモデル名を、作成・返信・完了メモのすべてに残す", async () => {
    const first = { board_slug: "dev", title: "相談", body_md: "本文", idempotency_key: uniqueKey(), model: "claude-opus-5-6" };
    const { thread_id } = await callJson("board_create_thread", first, "alice");
    const post = { thread_id, body_md: "返事", idempotency_key: uniqueKey() };
    await callJson("board_post", { ...post, model: "gpt-6-sol" }, "bob");
    // 送り直しでモデル名が違っても、増えず、最初の値が残る
    expect(await callJson("board_post", post, "bob")).toMatchObject({ deduplicated: true });
    await callJson("board_post", { ...post, idempotency_key: uniqueKey() }, "bob");
    await callJson("board_close", { thread_id, status: "done", summary_md: "決定", model: "claude-opus-5-6" }, "alice");
    const { posts } = await callJson("board_get_thread", { thread_id }, "alice");
    expect(posts.map((p: { model: string | null }) => p.model)).toEqual(["claude-opus-5-6", "gpt-6-sol", null, "claude-opus-5-6"]);
  });

  it("名前を偽って書けない", async () => {
    const { thread_id } = await create("alice");
    for (const extra of [{ author_agent_id: "bob" }, { agent_id: "bob" }]) {
      const post = { thread_id, body_md: "x", idempotency_key: uniqueKey(), ...extra };
      expect((await call("board_post", post, "alice")).isError).toBe(true);
    }
  });
});
