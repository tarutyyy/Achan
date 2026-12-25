import { proposalInput } from "@agent-chan/shared";
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { closeThread } from "../src/db/claims.ts";
import { approveProposal, getProposal, listPendingProposals, submitProposal } from "../src/db/proposals.ts";
import { addLogs, api, count, newThread, NOW } from "./helpers.ts";

const get = (path: string) => api("curator", "GET", `/api/internal${path}`);
const post = (path: string, body: unknown) => api("curator", "POST", `/api/internal${path}`, body);
const unprocessed = async () => (await get("/unprocessed-logs")).body.logs as { id: string; content: string }[];
const result = (ids: string[], extra: object = {}) => ({
  proposals: [
    {
      action: "create",
      target_slug: "infra/d1",
      title: "D1",
      body_md: "決まり",
      rationale: "会話で決まった",
      source_refs: [{ type: "log", id: ids[0] }],
    },
  ],
  processed_log_ids: ids,
  processed_thread_ids: [],
  ...extra,
});

describe("編纂係の窓口", () => {
  it("材料を読み、提案と処理済みの記録を一度に行う。Wikiは承認まで変わらない", async () => {
    await addLogs(["質問", "回答"]);
    const { thread } = await newThread();
    await closeThread(env.DB, { kind: "owner", name: "owner" }, { thread_id: thread.id, status: "done" }, NOW);
    expect((await get("/uncurated-threads")).body.threads).toMatchObject([{ id: thread.id, posts: [{ res_no: 1 }] }]);

    const ids = (await unprocessed()).map((log) => log.id);
    const { status, body } = await post("/curation-results", result(ids, { processed_thread_ids: [thread.id] }));
    expect(status).toBe(200);
    expect(body.proposal_ids).toHaveLength(1);
    expect(await unprocessed()).toEqual([]);
    expect((await get("/uncurated-threads")).body.threads).toEqual([]);
    expect((await get("/memories")).body.memories).toEqual([]);

    const [proposal] = await listPendingProposals(env.DB, 1);
    expect(proposal?.created_by).toBe("curator-1");
    await approveProposal(env.DB, proposal!.id, "owner", NOW);
    expect((await get("/memories")).body.memories).toMatchObject([{ slug: "infra/d1", version: 1 }]);
    expect((await get("/memories/infra/d1")).body).toMatchObject({ body_md: "決まり" });
  });

  it("同じ結果を2回送ると409になり、提案は増えない", async () => {
    await addLogs(["質問"]);
    const body = result((await unprocessed()).map((log) => log.id));
    await post("/curation-results", body);
    expect(await post("/curation-results", body)).toMatchObject({ status: 409, body: { error: { code: "ALREADY_PROCESSED" } } });
    expect(await count("memory_proposals")).toBe(1);
  });

  it("自分の承認待ちの案を、新しい案に置き換える", async () => {
    await addLogs(["質問", "続き"]);
    const [first, second] = await unprocessed();
    const old = (await post("/curation-results", result([first!.id]))).body.proposal_ids[0];
    expect((await get("/pending-proposals")).body.proposals).toMatchObject([
      { id: old, slug: "infra/d1", body_md: "決まり", source_refs: [{ id: first!.id }], is_mine: true },
    ]);
    const { body } = await post("/curation-results", result([second!.id], { replaced_proposal_ids: [old] }));
    expect((await listPendingProposals(env.DB, 10)).map((p) => p.id)).toEqual(body.proposal_ids);
    expect(await getProposal(env.DB, old)).toMatchObject({ status: "rejected", review_note: "新しい案に置き換えました" });
  });

  it("審査が済んだ案や、ほかのAIの案は置き換えられず、何も登録しない", async () => {
    await addLogs(["質問", "続き"]);
    const [first, second] = await unprocessed();
    const reviewed = (await post("/curation-results", result([first!.id]))).body.proposal_ids[0];
    await approveProposal(env.DB, reviewed, "owner", NOW);
    const input = proposalInput.parse({ ...result([first!.id]).proposals[0], target_slug: "infra/x" });
    const { proposal: other } = await submitProposal(env.DB, input, { agent_id: "alice" }, NOW);
    expect((await get("/pending-proposals")).body.proposals).toMatchObject([{ id: other.id, is_mine: false }]);
    for (const id of [reviewed, other.id]) {
      const response = await post("/curation-results", result([second!.id], { replaced_proposal_ids: [id] }));
      expect(response).toMatchObject({ status: 409, body: { error: { code: "ALREADY_PROCESSED" } } });
    }
    expect(await getProposal(env.DB, reviewed)).toMatchObject({ status: "approved" });
    expect(await getProposal(env.DB, other.id)).toMatchObject({ status: "pending" });
    expect(await count("memory_proposals")).toBe(2);
    expect(await unprocessed()).toHaveLength(1);
  });

  it("1件でも決まりに合わなければ、何も登録しない", async () => {
    await addLogs(["質問"]);
    const [log] = await unprocessed();
    const valid = result([log!.id]);
    const broken = { ...valid.proposals[0], source_refs: [] };
    expect((await post("/curation-results", { ...valid, proposals: [...valid.proposals, broken] })).status).toBe(400);
    expect(await unprocessed()).toHaveLength(1);
  });

  it("退避の完了で本文を消す。未処理のログは変えない", async () => {
    await addLogs(["済み", "まだ"]);
    const [done, pending] = await unprocessed();
    await post("/curation-results", result([done!.id]));
    const ack = { log_ids: [done!.id, pending!.id] };
    expect((await post("/logs/archive-ack", ack)).body).toEqual({ archived_count: 1 });
    expect((await post("/logs/archive-ack", ack)).body).toEqual({ archived_count: 0 });
    expect(await unprocessed()).toMatchObject([{ content: "まだ" }]);
    expect(await addLogs(["済み", "まだ"])).toMatchObject({ inserted_count: 0, skipped_count: 2 });
  });

  it("件数の指定と続きの読み込みができ、おかしな値は断る", async () => {
    await addLogs(["1", "2", "3"]);
    const first = (await get("/unprocessed-logs?limit=2")).body;
    const second = (await get(`/unprocessed-logs?limit=2&cursor=${encodeURIComponent(first.next_cursor)}`)).body;
    expect([...first.logs, ...second.logs]).toHaveLength(3);
    for (const query of ["limit=0", "limit=101", "limit=x", "cursor=x", "unknown=1"]) {
      expect((await get(`/unprocessed-logs?${query}`)).status, query).toBe(400);
    }
    expect((await get("/memories/none")).status).toBe(404);
    expect((await get("/memories/..%2Fx")).status).toBe(400);
  });
});
