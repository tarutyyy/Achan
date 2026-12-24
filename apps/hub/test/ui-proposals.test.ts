import { proposalInput } from "@agent-chan/shared";
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { getMemory } from "../src/db/memories.ts";
import { approveProposal, getProposal, submitProposal } from "../src/db/proposals.ts";
import { diff } from "../src/ui/diff.ts";
import { addLogs, count, NOW } from "./helpers.ts";
import { open, submit } from "./ui-client.ts";

const propose = async (body_md: string, base_version?: number, refs = [{ type: "agent", id: "alice" }]) => {
  const input = proposalInput.parse({
    action: base_version ? "update" : "create",
    ...(base_version && { base_version }),
    target_slug: "infra/d1",
    title: "D1",
    body_md,
    rationale: "会話で決まった",
    source_refs: refs,
  });
  return (await submitProposal(env.DB, input, { agent_id: "alice" }, NOW)).proposal.id;
};
const status = async (id: string) => (await getProposal(env.DB, id)).status;

describe("承認の画面", () => {
  it("違いを見て承認すると、Wikiに反映される", async () => {
    await approveProposal(env.DB, await propose("一行目\n二行目"), "owner", NOW);
    const id = await propose("一行目\n<b>書き換え</b>", 1);
    expect((await open("/")).text).toContain("1件、承認を待っています");
    expect((await open("/proposals")).text).toContain(`/proposals/${id}`);
    const { text } = await open(`/proposals/${id}`);
    expect(text).toContain('<span class="del">- 二行目');
    expect(text).toContain('<span class="add">+ &lt;b&gt;書き換え&lt;/b&gt;');

    const response = await submit(`/proposals/${id}/approve`);
    expect([response.status, response.headers.get("location")]).toEqual([303, "/proposals"]);
    expect(await getMemory(env.DB, "infra/d1")).toMatchObject({ version: 2, body_md: "一行目\n<b>書き換え</b>" });
    expect((await submit(`/proposals/${id}/approve`)).status).toBe(409);
    expect((await open(`/proposals/${id}`)).text).not.toContain("/approve");
  });

  it("却下すると理由が残り、選べば根拠を編纂に戻す", async () => {
    await addLogs(["x"]);
    const log = (await env.DB.prepare("UPDATE interaction_logs SET processed_at = 1 RETURNING id").first<string>("id"))!;
    const processed = () => env.DB.prepare("SELECT processed_at FROM interaction_logs").first("processed_at");
    const refs = [{ type: "log", id: log }];

    const first = await propose("A", undefined, refs);
    await submit(`/proposals/${first}/reject`, { note: "まだ早い" });
    expect(await getProposal(env.DB, first)).toMatchObject({ status: "rejected", review_note: "まだ早い" });
    expect(await processed()).toBe(1);

    await submit(`/proposals/${await propose("B", undefined, refs)}/reject`, { requeue: "1" });
    expect(await processed()).toBeNull();
    expect(await count("memories")).toBe(0);
  });

  it("古くなった提案には、承認のボタンを出さない", async () => {
    await approveProposal(env.DB, await propose("1"), "owner", NOW);
    const stale = await propose("2", 1);
    await approveProposal(env.DB, await propose("3", 1), "owner", NOW);
    const { text } = await open(`/proposals/${stale}`);
    expect(text).toContain("承認できません");
    expect(text).not.toContain("/approve");
    expect((await submit(`/proposals/${stale}/approve`)).status).toBe(409);
  });

  it("別のサイトから送られた操作を断る", async () => {
    const id = await propose("A");
    const path = `/proposals/${id}/approve`;
    const other = crypto.randomUUID();
    for (const options of [
      { origin: "https://evil.example" },
      { origin: "null" },
      { origin: null },
      { csrf: "" },
      { csrf: other },
      { cookie: "" },
      { cookie: "achan_csrf=", csrf: "" },
    ]) {
      expect((await submit(path, {}, options)).status, JSON.stringify(options)).toBe(403);
    }
    expect(await status(id)).toBe("pending");
    expect((await open(`/api/admin${path}`)).status).toBe(404); // GETでは動かない
    expect(await status(id)).toBe("pending");
  });
});

describe("違いの表示", () => {
  it("変わっていない部分を省き、変更は1行も省かない", () => {
    const lines = Array.from({ length: 100 }, (_, i) => `行${i}`);
    const changed = lines.with(50, "変更");
    const result = diff(lines.join("\n"), changed.join("\n"));
    expect(result.filter((l) => l.kind === "add")).toEqual([{ kind: "add", text: "変更" }]);
    expect(result.filter((l) => l.kind === "del")).toEqual([{ kind: "del", text: "行50" }]);
    expect(result.length).toBeLessThan(12);
  });

  it("全部違う長い記事でも、すぐに終わる", () => {
    const text = (mark: string) => Array.from({ length: 10_000 }, (_, i) => `${mark}${i}`).join("\n");
    const start = Date.now();
    const result = diff(text("前"), text("後"));
    expect(Date.now() - start).toBeLessThan(2_000);
    expect(result.filter((l) => l.kind === "add")).toHaveLength(10_000);
  });
});
