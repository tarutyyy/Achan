import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { approveProposal, getProposal } from "../src/db/proposals.ts";
import { count, newThread, NOW, uniqueKey } from "./helpers.ts";
import { call, callJson } from "./mcp-client.ts";

const input = (extra: object = {}) => ({
  action: "create",
  target_slug: "infra/d1",
  title: "D1の決まり",
  body_md: "上限は100個",
  rationale: "調べて分かった",
  idempotency_key: uniqueKey(),
  ...extra,
});
const propose = (extra?: object, agent?: string) => callJson("memory_propose", input(extra), agent);
const approve = (id: string) => approveProposal(env.DB, id, "owner", NOW);

describe("MCPからのWiki", () => {
  it("提案しても、承認されるまでWikiは変わらない", async () => {
    const { proposal_id, status } = await propose({}, "alice");
    expect(status).toBe("pending");
    expect(await count("memories")).toBe(0);
    expect((await call("memory_get", { slug: "infra/d1" })).text).toContain("NOT_FOUND");
    expect(await callJson("memory_search", { query: "上限" })).toEqual({ memories: [], partial_match: false });

    await approve(proposal_id);
    expect(await callJson("memory_get", { slug: "infra/d1" })).toMatchObject({ body_md: "上限は100個", version: 1 });
    expect((await callJson("memory_search", { query: "D1 上限" })).memories).toMatchObject([{ slug: "infra/d1" }]);
  });

  it("見出しの一覧を、名前の前半で絞って読める", async () => {
    for (const target_slug of ["infra/d1", "infra", "infra-old/x", "user/style"]) {
      await approve((await propose({ target_slug })).proposal_id);
    }
    const slugs = async (extra: Record<string, unknown>) =>
      (await callJson("memory_list", extra)).memories.map((m: { slug: string }) => m.slug);
    expect(await slugs({})).toEqual(["infra", "infra-old/x", "infra/d1", "user/style"]);
    expect(await slugs({ prefix: "infra" })).toEqual(["infra", "infra/d1"]);
    expect(await slugs({ prefix: "none" })).toEqual([]);
  });

  it("根拠に、提案したAIの名前が必ず残る。偽れない", async () => {
    const { thread } = await newThread();
    const refs = [{ type: "thread", id: thread.id }];
    const { proposal_id } = await propose({ source_refs: refs }, "alice");
    expect(await getProposal(env.DB, proposal_id)).toMatchObject({
      created_by: "alice",
      source_refs: [...refs, { type: "agent", id: "alice" }],
    });
    expect((await call("memory_propose", input({ source_refs: [{ type: "agent", id: "bob" }] }))).isError).toBe(true);
    expect((await call("memory_propose", input({ source_refs: [{ type: "log", id: "nothing" }] }))).text).toContain("INVALID_INPUT");
  });

  it("更新には読んだ版が必要で、古い版からの更新は断る", async () => {
    await approve((await propose()).proposal_id);
    expect((await call("memory_propose", input({ action: "update" }))).isError).toBe(true);
    expect((await call("memory_propose", input({ base_version: 1 }))).isError).toBe(true);
    await approve((await propose({ action: "update", base_version: 1, body_md: "上限は200個" })).proposal_id);
    const stale = await call("memory_propose", input({ action: "update", base_version: 1 }));
    expect(stale.text).toContain("STALE_PROPOSAL");
  });

  it("削除は提案できない", async () => {
    await approve((await propose()).proposal_id);
    expect((await call("memory_propose", input({ action: "delete", base_version: 1 }))).isError).toBe(true);
  });

  it("承認待ちは20件まで。送り直しは数えない", async () => {
    for (let i = 0; i < 19; i++) await propose({ target_slug: `a/${i}` });
    const last = input({ target_slug: "a/last" });
    expect(await callJson("memory_propose", last)).toMatchObject({ deduplicated: false });
    expect(await callJson("memory_propose", last)).toMatchObject({ deduplicated: true });
    expect((await call("memory_propose", input({ target_slug: "a/x" }))).text).toContain("PROPOSAL_LIMIT_REACHED");
  });
});
