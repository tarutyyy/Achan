import { proposalInput } from "@agent-chan/shared";
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { getMemory, searchMemories } from "../src/db/memories.ts";
import {
  approveProposal,
  insertProposal,
  listPendingProposals,
  listRevisions,
  rejectProposal,
  submitProposal,
  type SubmitOptions,
} from "../src/db/proposals.ts";
import { count, NOW } from "./helpers.ts";

const slug = "infra/d1";
const parse = (input: object) =>
  proposalInput.parse({
    target_slug: slug,
    rationale: "会話で決まった",
    source_refs: [{ type: "log", id: "l1" }],
    ...input,
  });
const create = (body_md = "最初") => parse({ action: "create", title: "D1", body_md });
const update = (base_version: number, body_md: string) =>
  parse({ action: "update", base_version, title: "D1", body_md, tags: ["infra"] });
const remove = (base_version: number) => parse({ action: "delete", base_version });

const submit = async (input: ReturnType<typeof parse>, options: Partial<SubmitOptions> = {}) =>
  (await submitProposal(env.DB, input, { agent_id: "curator", ...options }, NOW)).proposal.id;
const approve = (id: string) => approveProposal(env.DB, id, "owner", NOW + 1);
const apply = async (input: ReturnType<typeof parse>) => approve(await submit(input));

describe("更新案の承認", () => {
  it("承認するまで、Wikiは変わらない", async () => {
    const id = await submit(create());
    expect(await count("memories")).toBe(0);
    expect(await listPendingProposals(env.DB, 10)).toHaveLength(1);

    expect(await approve(id)).toMatchObject({ status: "approved", reviewed_by: "owner" });
    expect(await getMemory(env.DB, slug)).toMatchObject({ body_md: "最初", version: 1, updated_by: "curator" });
    expect(await listPendingProposals(env.DB, 10)).toEqual([]);
  });

  it("更新すると版が進み、前の内容は履歴に残る", async () => {
    await apply(create());
    await apply(update(1, "書き足した内容"));
    expect(await getMemory(env.DB, slug)).toMatchObject({ version: 2, body_md: "書き足した内容", tags: ["infra"] });
    expect((await listRevisions(env.DB, slug)).map((r) => [r.version, r.body_md])).toEqual([
      [2, "書き足した内容"],
      [1, "最初"],
    ]);
    expect((await searchMemories(env.DB, { query: "書き足した", limit: 5 })).memories).toHaveLength(1);
  });

  it("同時に何度承認しても、反映は1回だけ", async () => {
    await apply(create());
    const id = await submit(update(1, "更新"));
    const results = await Promise.allSettled([approve(id), approve(id), approve(id)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    for (const r of results) {
      if (r.status === "rejected") expect(r.reason).toMatchObject({ code: "ALREADY_REVIEWED" });
    }
    expect(await getMemory(env.DB, slug)).toMatchObject({ version: 2 });
    expect(await count("memory_revisions")).toBe(2);
  });

  it("古い版への提案では上書きせず、何も変えない", async () => {
    await apply(create());
    const [first, second] = [await submit(update(1, "先")), await submit(update(1, "後"))];
    await approve(first);
    await expect(approve(second)).rejects.toMatchObject({ code: "STALE_PROPOSAL" });
    expect(await getMemory(env.DB, slug)).toMatchObject({ body_md: "先", version: 2 });
    expect(await count("memory_revisions")).toBe(2);
    expect(await listPendingProposals(env.DB, 10)).toHaveLength(1);
  });

  it("同じslugの新規作成が2つあっても、後の承認は断る", async () => {
    const [first, second] = [await submit(create("A")), await submit(create("B"))];
    await approve(first);
    await expect(approve(second)).rejects.toMatchObject({ code: "STALE_PROPOSAL" });
    expect((await getMemory(env.DB, slug)).body_md).toBe("A");
  });

  it("削除後に同じslugで作り直せる。古い提案は、作り直した記事に効かない", async () => {
    await apply(create());
    const stale = await submit(update(1, "古い提案"));
    await apply(remove(1));
    await expect(getMemory(env.DB, slug)).rejects.toMatchObject({ code: "NOT_FOUND" });

    await apply(create("作り直し"));
    expect(await getMemory(env.DB, slug)).toMatchObject({ version: 3, body_md: "作り直し" });
    await expect(approve(stale)).rejects.toMatchObject({ code: "STALE_PROPOSAL" });
    const deleted = (await listRevisions(env.DB, slug)).find((r) => r.action === "delete");
    expect(deleted).toMatchObject({ version: 2, body_md: "最初" });
  });

  it("却下した提案は反映されず、あとから承認もできない", async () => {
    const id = await submit(create());
    const rejected = await rejectProposal(env.DB, id, "owner", { note: "不要" }, NOW);
    expect(rejected).toMatchObject({ status: "rejected", review_note: "不要" });
    await expect(approve(id)).rejects.toMatchObject({ code: "ALREADY_REVIEWED" });
    await expect(rejectProposal(env.DB, id, "owner", {}, NOW)).rejects.toMatchObject({ code: "ALREADY_REVIEWED" });
    await expect(approve(crypto.randomUUID())).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await count("memories")).toBe(0);
  });
});

describe("更新案の提出", () => {
  it("今の版と違う前提の提案は、提出の時点で断る", async () => {
    await expect(submit(update(1, "x"))).rejects.toMatchObject({ code: "STALE_PROPOSAL" });
    await apply(create());
    await expect(submit(create())).rejects.toMatchObject({ code: "STALE_PROPOSAL" });
    await expect(submit(update(2, "x"))).rejects.toMatchObject({ code: "STALE_PROPOSAL" });
  });

  it("送り直しても増えない。承認されたあとでも同じ提案を返す", async () => {
    const options = { idempotency_key: "k" };
    const id = await submit(create(), options);
    expect(await submit(create(), options)).toBe(id);
    await approve(id);
    expect(await submit(create(), options)).toBe(id);
    await expect(submit(create("別"), options)).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_REUSED" });
    expect(await count("memory_proposals")).toBe(1);
  });

  it("承認待ちの件数を制限できる。同時に出しても超えない", async () => {
    const options = { agent_id: "alice", pending_limit: 2 };
    const results = await Promise.allSettled([1, 2, 3, 4].map(() => submit(create(), options)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(2);
    await expect(submit(create(), options)).rejects.toMatchObject({ code: "PROPOSAL_LIMIT_REACHED" });
    await submit(create(), { ...options, agent_id: "bob" });
  });

  it("本文のない更新案は、データベースにも保存できない", async () => {
    const broken = { ...create(), title: undefined } as unknown as ReturnType<typeof create>;
    await expect(insertProposal(env.DB, broken, { agent_id: "x" }, NOW).run()).rejects.toThrow(/CHECK/);
  });
});
