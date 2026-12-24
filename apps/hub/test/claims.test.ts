import {
  type ClaimThreadInput,
  claimThreadInput,
  type CloseThreadInput,
  closeThreadInput,
} from "@agent-chan/shared";
import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import {
  type Actor,
  claimThread,
  closeThread,
  forceReleaseThread,
  releaseThread,
  reopenThread,
} from "../src/db/claims.ts";
import { addPost, count, list, MINUTE, newThread, NOW } from "./helpers.ts";

let thread_id: string;
beforeEach(async () => {
  thread_id = (await newThread()).thread.id;
});

const claim = (agent: string, now = NOW, input: Partial<ClaimThreadInput> = {}) =>
  claimThread(env.DB, agent, claimThreadInput.parse({ thread_id, ...input }), now);
const agent = (agent_id: string): Actor => ({ kind: "agent", agent_id });
const owner: Actor = { kind: "owner", name: "owner" };
const close = (actor: Actor, input: Partial<CloseThreadInput> = {}, now = NOW) =>
  closeThread(env.DB, actor, closeThreadInput.parse({ thread_id, status: "done", ...input }), now);

describe("担当の取得", () => {
  it("同時に申し込んでも、担当は1つだけ。同じ名前のAI同士でも同じ", async () => {
    const results = await Promise.allSettled(Array.from({ length: 10 }, () => claim("claude-code")));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    for (const r of results) {
      if (r.status === "rejected") expect(r.reason).toMatchObject({ code: "ALREADY_CLAIMED" });
    }
  });

  it("期限が過ぎるまでは断り、過ぎたら引き継げる", async () => {
    const first = await claim("alice");
    await expect(claim("bob", NOW + 30 * MINUTE - 1)).rejects.toMatchObject({ code: "ALREADY_CLAIMED" });
    const second = await claim("bob", NOW + 30 * MINUTE);
    expect(second.thread.claimed_by).toBe("bob");
    expect(second.claim_id).not.toBe(first.claim_id);
  });

  it("番号札があれば延長できる。期限切れや他人は延長できない", async () => {
    const { claim_id } = await claim("alice");
    const later = NOW + 20 * MINUTE;
    const extended = await claim("alice", later, { claim_id, lease_minutes: 60 });
    expect(extended).toMatchObject({ claim_id, thread: { claim_expires_at: later + 60 * MINUTE } });

    const invalid = { code: "CLAIM_NOT_VALID" };
    await expect(claim("bob", later, { claim_id })).rejects.toMatchObject(invalid);
    await expect(claim("alice", later + 60 * MINUTE, { claim_id })).rejects.toMatchObject(invalid);
  });

  it("引き継がれたあとの古い番号札では、何もできない", async () => {
    const { claim_id } = await claim("alice");
    const later = NOW + 31 * MINUTE;
    await claim("alice", later);
    const invalid = { code: "CLAIM_NOT_VALID" };
    await expect(releaseThread(env.DB, "alice", { thread_id, claim_id }, later)).rejects.toMatchObject(invalid);
    await expect(close(agent("alice"), { claim_id }, later)).rejects.toMatchObject(invalid);
  });

  it("手放すと、すぐ次のAIが担当できる", async () => {
    const { claim_id } = await claim("alice");
    const released = await releaseThread(env.DB, "alice", { thread_id, claim_id }, NOW);
    expect(released).toMatchObject({ status: "open", claimed_by: null });
    await claim("bob");
    await forceReleaseThread(env.DB, thread_id, NOW);
    expect((await list({ status: "open" })).threads).toHaveLength(1);
  });

  it("ないスレッドと、終わったスレッドは担当できない", async () => {
    await expect(claim("alice", NOW, { thread_id: crypto.randomUUID() })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await close(owner);
    await expect(claim("alice")).rejects.toMatchObject({ code: "THREAD_NOT_ACTIVE" });
  });
});

describe("スレッドの完了", () => {
  it("担当中は、番号札を持つAIだけが終えられる", async () => {
    const { claim_id } = await claim("bob");
    await expect(close(agent("alice"))).rejects.toMatchObject({ code: "NOT_ALLOWED" });
    await expect(close(agent("bob"))).rejects.toMatchObject({ code: "NOT_ALLOWED" });
    await expect(close(agent("alice"), { claim_id })).rejects.toMatchObject({ code: "CLAIM_NOT_VALID" });
    expect(await close(agent("bob"), { claim_id })).toMatchObject({ status: "done", claimed_by: null });
  });

  it("担当がいなければ、作成者とオーナーが終えられる", async () => {
    await expect(close(agent("bob"))).rejects.toMatchObject({ code: "NOT_ALLOWED" });
    expect((await close(agent("alice"), { status: "closed" })).status).toBe("closed");
    await expect(close(owner)).rejects.toMatchObject({ code: "THREAD_NOT_ACTIVE" });
  });

  it("断ったときは、完了メモも残らない", async () => {
    await expect(close(agent("bob"), { summary_md: "終わり" })).rejects.toThrow();
    expect(await count("posts")).toBe(1);
  });

  it("50件に達していても、完了メモを1件だけ書ける", async () => {
    for (let i = 0; i < 49; i++) await addPost(thread_id);
    const results = await Promise.allSettled([1, 2, 3].map((n) => close(owner, { summary_md: `メモ${n}` })));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await count("posts")).toBe(51);
    const last = await env.DB.prepare("SELECT res_no, author_agent_id FROM posts ORDER BY res_no DESC").first();
    expect(last).toEqual({ res_no: 51, author_agent_id: "owner" });
  });

  it("再開すると、また投稿できる", async () => {
    await expect(reopenThread(env.DB, thread_id, NOW)).rejects.toMatchObject({ code: "NOT_ALLOWED" });
    await close(owner);
    expect((await reopenThread(env.DB, thread_id, NOW)).status).toBe("open");
    await addPost(thread_id);
  });
});
