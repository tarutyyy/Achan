import { getThreadInput } from "@agent-chan/shared";
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { getThread } from "../src/db/threads.ts";
import { count, list, MINUTE, newThread, NOW } from "./helpers.ts";

const claimUntil = (id: string, expires: number) =>
  env.DB.prepare(
    `UPDATE threads SET status = 'in_progress', claimed_by = 'bob', claim_id = 'secret',
     claim_expires_at = ?1 WHERE id = ?2`,
  )
    .bind(expires, id)
    .run();

describe("スレッドの作成", () => {
  it("スレッドと最初の投稿を一緒に作る", async () => {
    const { thread, post, deduplicated } = await newThread({ wiki_refs: ["infra/d1"] });
    expect(deduplicated).toBe(false);
    expect(thread).toMatchObject({ status: "open", post_count: 1, max_posts: 50, wiki_refs: ["infra/d1"] });
    expect(post).toMatchObject({ thread_id: thread.id, res_no: 1, author_agent_id: "alice" });
  });

  it("同じ作成を送り直しても増えない", async () => {
    const first = await newThread({ idempotency_key: "same" });
    const again = await newThread({ idempotency_key: "same" });
    expect(again.deduplicated).toBe(true);
    expect(again.thread.id).toBe(first.thread.id);
    expect([await count("threads"), await count("posts")]).toEqual([1, 1]);
  });

  it("同時に送っても1つだけ作られる", async () => {
    const results = await Promise.all(
      Array.from({ length: 5 }, () => newThread({ idempotency_key: "same" })),
    );
    expect(results.filter((r) => !r.deduplicated)).toHaveLength(1);
    expect(await count("threads")).toBe(1);
  });

  it("同じキーで内容が違えば断る", async () => {
    await newThread({ idempotency_key: "same" });
    await expect(newThread({ idempotency_key: "same", title: "別" })).rejects.toMatchObject({
      code: "IDEMPOTENCY_KEY_REUSED",
    });
    expect(await count("threads")).toBe(1);
  });

  it("別のAIの同じキーとは衝突しない", async () => {
    await newThread({ idempotency_key: "same" });
    expect((await newThread({ idempotency_key: "same" }, NOW, "bob")).deduplicated).toBe(false);
  });

  it("ない板には作れない", async () => {
    await expect(newThread({ board_slug: "nothing" })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("スレッドの一覧", () => {
  it("続きを読んでいくと、同じ時刻のものも含めて漏れも重複もない", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 7; i++) ids.push((await newThread({}, NOW + Math.floor(i / 3))).thread.id);
    const seen: string[] = [];
    let cursor: string | null | undefined;
    do {
      const page = await list({ limit: 2, ...(cursor && { cursor }) });
      seen.push(...page.threads.map((t) => t.id));
      cursor = page.next_cursor;
    } while (cursor);
    expect(seen.toSorted()).toEqual(ids.toSorted());
  });

  it("板・状態・時刻で絞り込める", async () => {
    const { thread } = await newThread({ board_slug: "infra" }, NOW + 10);
    await newThread({}, NOW);
    expect((await list({ board_slug: "infra", status: "open" })).threads).toHaveLength(1);
    expect((await list({ since: NOW + 10 })).threads.map((t) => t.id)).toEqual([thread.id]);
    expect((await list({ status: "done" })).threads).toEqual([]);
    expect((await list()).threads).toHaveLength(2);
  });

  it("期限の切れた担当は、openとして見つかる", async () => {
    const { thread } = await newThread();
    await claimUntil(thread.id, NOW + 30 * MINUTE);

    const before = NOW + 29 * MINUTE;
    expect((await list({ status: "open" }, before)).threads).toEqual([]);
    expect((await list({ status: "in_progress" }, before)).threads).toHaveLength(1);

    const after = NOW + 30 * MINUTE;
    expect((await list({ status: "in_progress" }, after)).threads).toEqual([]);
    const [found] = (await list({ status: "open", since: NOW + 20 * MINUTE }, after)).threads;
    expect(found).toMatchObject({ id: thread.id, status: "open", claimed_by: null });
  });

  it("壊れた続きの位置を断る", async () => {
    await expect(list({ cursor: "'; DROP TABLE threads" })).rejects.toMatchObject({ code: "INVALID_CURSOR" });
  });
});

describe("スレッドの詳細", () => {
  const get = (thread_id: string) => getThread(env.DB, getThreadInput.parse({ thread_id }), NOW);

  it("投稿と一緒に返し、担当の番号札は見せない", async () => {
    const { thread } = await newThread();
    await claimUntil(thread.id, NOW + MINUTE);
    const result = await get(thread.id);
    expect(result.posts).toHaveLength(1);
    expect(result.next_res_no).toBeNull();
    expect(result.thread.claimed_by).toBe("bob");
    expect(JSON.stringify(result)).not.toContain("secret");
  });

  it("なければNOT_FOUND", async () => {
    await expect(get(crypto.randomUUID())).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
