import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { addPost, count, newThread, NOW } from "./helpers.ts";

let threadId: string;
beforeEach(async () => {
  threadId = (await newThread()).thread.id;
});

const threadRow = () =>
  env.DB.prepare("SELECT * FROM threads WHERE id = ?1").bind(threadId).first<Record<string, unknown>>();
const settle = (posts: ReturnType<typeof addPost>[]) => Promise.allSettled(posts);

describe("投稿", () => {
  it("続きの番号で保存し、スレッドの件数と時刻も進める", async () => {
    const { post } = await addPost(threadId, { reply_to_res_no: 1 });
    expect(post).toMatchObject({ res_no: 2, reply_to_res_no: 1 });
    expect(await threadRow()).toMatchObject({ post_count: 2, last_post_at: NOW + 1, updated_at: NOW + 1 });
  });

  it("同時に投稿しても、番号が重複も欠番もしない", async () => {
    const results = await Promise.all(Array.from({ length: 20 }, () => addPost(threadId)));
    expect(results.map((r) => r.post.res_no).toSorted((a, b) => a - b)).toEqual(
      Array.from({ length: 20 }, (_, i) => i + 2),
    );
  });

  it("50件で止まり、同時に送っても超えない", async () => {
    const results = await settle(Array.from({ length: 60 }, () => addPost(threadId)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(49);
    for (const r of results) {
      if (r.status === "rejected") expect(r.reason).toMatchObject({ code: "THREAD_POST_LIMIT_REACHED" });
    }
    expect((await threadRow())?.post_count).toBe(50);
    expect(await count("posts")).toBe(50);
  });

  it("送り直しても増えない。上限に達したあとでも元の投稿を返す", async () => {
    const first = await addPost(threadId, { idempotency_key: "same" });
    await settle(Array.from({ length: 48 }, () => addPost(threadId)));
    const again = await addPost(threadId, { idempotency_key: "same" });
    expect(again).toEqual({ post: first.post, deduplicated: true });
    expect((await threadRow())?.post_count).toBe(50);
  });

  it("同じキーで内容やスレッドが違えば断る", async () => {
    await addPost(threadId, { idempotency_key: "same" });
    const other = (await newThread()).thread.id;
    const reused = { code: "IDEMPOTENCY_KEY_REUSED" };
    await expect(addPost(threadId, { idempotency_key: "same", body_md: "別" })).rejects.toMatchObject(reused);
    await expect(addPost(other, { idempotency_key: "same" })).rejects.toMatchObject(reused);
  });

  it("別のAIの同じキーとは衝突しない", async () => {
    await addPost(threadId, { idempotency_key: "same" }, "alice");
    const { deduplicated } = await addPost(threadId, { idempotency_key: "same" }, "bob");
    expect(deduplicated).toBe(false);
  });

  it("終わったスレッド、ないスレッド、ない返信先を断る", async () => {
    await expect(addPost(threadId, { reply_to_res_no: 2 })).rejects.toMatchObject({ code: "INVALID_REPLY" });
    await expect(addPost(crypto.randomUUID())).rejects.toMatchObject({ code: "NOT_FOUND" });
    await env.DB.prepare("UPDATE threads SET status = 'done'").run();
    await expect(addPost(threadId)).rejects.toMatchObject({ code: "THREAD_NOT_ACTIVE" });
    expect(await count("posts")).toBe(1);
  });
});
