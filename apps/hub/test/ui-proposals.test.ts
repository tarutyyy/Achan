import { proposalInput } from "@agent-chan/shared";
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { getMemory } from "../src/db/memories.ts";
import { approveProposal, getProposal, listRevisions, submitProposal } from "../src/db/proposals.ts";
import { diff } from "../src/ui/diff.ts";
import { addLogs, count, NOW } from "./helpers.ts";
import { open, submit } from "./ui-client.ts";

const propose = async (
  body_md: string,
  base_version?: number,
  refs = [{ type: "agent", id: "alice" }],
  target_slug = "infra/d1",
  now = NOW,
) => {
  const input = proposalInput.parse({
    action: base_version ? "update" : "create",
    ...(base_version && { base_version }),
    target_slug,
    title: "D1",
    body_md,
    rationale: "会話で決まった",
    source_refs: refs,
  });
  return (await submitProposal(env.DB, input, { agent_id: "alice" }, now)).proposal.id;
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

describe("続けて審査する", () => {
  const at = (slug: string, order: number) => propose(`本文 ${slug}`, undefined, undefined, slug, NOW + order);
  const location = async (path: string, fields = {}) => (await submit(path, fields)).headers.get("location");

  it("1件を終えると次の提案へ進み、最後は一覧に戻る", async () => {
    const [a, b, c] = [await at("a", 1), await at("b", 2), await at("c", 3)];
    expect(await location(`/proposals/${b}/approve`)).toBe(`/proposals/${c}?done=approved`);
    expect((await open(`/proposals/${c}?done=approved`)).text).toContain("前の提案を承認しました");
    expect(await location(`/proposals/${c}/reject`)).toBe(`/proposals/${a}?done=rejected`);
    expect(await location(`/proposals/${a}/approve`)).toBe("/proposals");
  });

  it("選んだものだけをまとめて承認し、同じ記事への提案は古い1件だけを通す", async () => {
    const first = await at("a", 1);
    const second = await at("a", 2);
    const b = await at("b", 3);
    const unselected = await at("c", 4);
    const path = await location("/proposals/approve", { "ids[]": [second, first, b, b] });
    expect(path).toBe("/proposals?approved=2&failed=1");
    expect(await Promise.all([first, second, b, unselected].map(status))).toEqual([
      "approved",
      "pending",
      "approved",
      "pending",
    ]);
    expect(await getMemory(env.DB, "a")).toMatchObject({ version: 1, body_md: "本文 a" });
    expect(await count("memory_revisions")).toBe(2);
    expect((await open(path!)).text).toContain("2件を承認しました");
    expect(await location("/proposals/approve")).toBe("/proposals?approved=0&failed=0");
  });

  it("削除・大きく減る更新・古い提案は、一覧から選べない", async () => {
    await approveProposal(env.DB, await propose("長い本文".repeat(10)), "owner", NOW);
    const halved = await propose("短い", 1);
    const stale = await propose("長い本文".repeat(9), 1);
    const isSelectable = async (id: string) => (await open("/proposals")).text.includes(`value="${id}"`);
    expect(await isSelectable(halved)).toBe(false);
    expect((await open(`/proposals/${halved}`)).text).toContain("半分以下");
    expect(await isSelectable(stale)).toBe(true);
    await approveProposal(env.DB, halved, "owner", NOW);
    expect(await isSelectable(stale)).toBe(false);
    const input = proposalInput.parse({
      action: "delete", base_version: 2, target_slug: "infra/d1", rationale: "不要", source_refs: [{ type: "agent", id: "a" }],
    });
    const { proposal } = await submitProposal(env.DB, input, { agent_id: "alice" }, NOW);
    expect(await isSelectable(proposal.id)).toBe(false);
    expect((await submit(`/proposals/${proposal.id}/approve-edited`, { title: "x", tags: "", body_md: "x" })).status).toBe(400);
  });
});

describe("直して承認する", () => {
  const fields = { title: "直した題名", tags: "infra、 d1, infra", body_md: "一行目\r\n二行目" };

  it("Wikiには直した内容が、提案には元の内容が残る", async () => {
    const id = await propose("AIの本文");
    expect((await submit(`/proposals/${id}/approve-edited`, fields)).status).toBe(303);
    const expected = { title: "直した題名", tags: ["infra", "d1"], body_md: "一行目\n二行目" };
    expect(await getMemory(env.DB, "infra/d1")).toMatchObject({ ...expected, updated_by: "owner", version: 1 });
    expect((await listRevisions(env.DB, "infra/d1"))[0]).toMatchObject({ ...expected, changed_by: "owner" });
    expect(await getProposal(env.DB, id)).toMatchObject({ status: "approved", proposed_body_md: "AIの本文" });
  });

  it("何も直していなければ、ふつうの承認と同じに扱う", async () => {
    const id = await propose("一行目\n二行目");
    await submit(`/proposals/${id}/approve-edited`, { title: "D1", tags: "", body_md: "一行目\r\n二行目" });
    expect(await getMemory(env.DB, "infra/d1")).toMatchObject({ updated_by: "alice" });
  });

  it("承認できなかったときは、直した文章を画面に残す", async () => {
    const id = await propose("A");
    const empty = await submit(`/proposals/${id}/approve-edited`, { ...fields, title: " " });
    expect(empty.status).toBe(400);
    expect(await status(id)).toBe("pending");
    await submit(`/proposals/${id}/reject`);
    const late = await submit(`/proposals/${id}/approve-edited`, { ...fields, body_md: "<b>直した</b>" });
    expect(late.status).toBe(409);
    expect(late.text).toContain("&lt;b&gt;直した&lt;/b&gt;");
    expect(await count("memories")).toBe(0);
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
