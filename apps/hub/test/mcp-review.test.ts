import { proposalInput } from "@agent-chan/shared";
import { applyD1Migrations, env, reset } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { findMemory } from "../src/db/memories.ts";
import { approveProposal, getProposal, listRevisions, submitProposal } from "../src/db/proposals.ts";
import { authenticateToken } from "../src/db/tokens.ts";
import { sha256Hex } from "../src/db/util.ts";
import { addLogs, count, NOW } from "./helpers.ts";
import { connect, connectReviewer } from "./mcp-client.ts";

async function propose(extra: Record<string, unknown> = {}, now = NOW) {
  const input = proposalInput.parse({
    action: "create",
    target_slug: "infra/d1",
    title: "D1の決まり",
    body_md: "上限は100個",
    tags: ["infra"],
    rationale: "調べて分かった",
    source_refs: [{ type: "agent", id: "alice" }],
    ...extra,
  });
  return (await submitProposal(env.DB, input, { agent_id: "alice" }, now)).proposal.id;
}

async function review(name: string, args: Record<string, unknown> = {}) {
  const client = await connectReviewer();
  const result = await client.callTool({ name, arguments: args });
  const text = (result.content as { text: string }[])[0]!.text;
  return { isError: result.isError ?? false, text, json: () => JSON.parse(text) };
}
const read = async (proposal_id: string) => (await review("review_get", { proposal_id })).json();
const approve = async (proposal_id: string, extra: Record<string, unknown> = {}) => {
  const { confirm_code } = await read(proposal_id);
  return review("review_approve", { proposal_id, confirm_code, owner_words: "これは承認", ...extra });
};

describe("チャットからの承認", () => {
  it("承認の道具は、専用の鍵にだけ見える", async () => {
    const names = async (client: Awaited<ReturnType<typeof connect>>) =>
      (await client.listTools()).tools.map((tool) => tool.name);
    expect(await names(await connectReviewer())).toEqual([
      "review_list", "review_get", "review_approve", "review_reject",
    ]);
    const agent = await connect("codex");
    expect((await names(agent)).filter((name) => name.startsWith("review_"))).toEqual([]);

    const id = await propose();
    const { confirm_code } = await read(id);
    const args = { proposal_id: id, confirm_code, owner_words: "承認" };
    const refused = await agent.callTool({ name: "review_approve", arguments: args }).then(
      (result) => result.isError === true,
      () => true,
    );
    expect(refused).toBe(true);
    expect((await getProposal(env.DB, id)).status).toBe("pending");
  });

  it("判断の道具には、実行前の確認を促す印が付く", async () => {
    const { tools } = await (await connectReviewer()).listTools();
    const flags = Object.fromEntries(tools.map((t) => [t.name, [t.annotations?.readOnlyHint, t.annotations?.destructiveHint]]));
    expect(flags).toMatchObject({
      review_list: [true, undefined],
      review_get: [true, undefined],
      review_approve: [false, true],
      review_reject: [false, true],
    });
  });

  it("一覧から中身を読んで承認すると、オーナーの言葉と経路が残る", async () => {
    const id = await propose();
    const other = await propose({ target_slug: "infra/kv" }, NOW + 1);
    const list = (await review("review_list")).json();
    expect(list).toMatchObject({ pending_total: 2, proposals: [{ proposal_id: id, warning: null }, { proposal_id: other }] });
    expect(JSON.stringify(list)).not.toContain("上限は100個");
    expect(await read(id)).toMatchObject({ body_md: "上限は100個", changes: null, next_proposal_id: other });

    expect((await approve(id)).json()).toMatchObject({ status: "approved", pending_total: 1 });
    expect(await findMemory(env.DB, "infra/d1")).toMatchObject({ body_md: "上限は100個", version: 1, updated_by: "alice" });
    expect(await getProposal(env.DB, id)).toMatchObject({
      reviewed_by: "owner（codex経由）",
      review_note: "チャットで承認: 「これは承認」",
    });
    expect((await review("review_get", { proposal_id: id })).text).toContain("ALREADY_REVIEWED");
  });

  it("中身を読んでいない提案と、オーナーの言葉がない承認は断る", async () => {
    const id = await propose();
    const other = await read(await propose({ target_slug: "infra/kv" }));
    for (const confirm_code of ["unknown", other.confirm_code]) {
      expect((await approve(id, { confirm_code })).text).toContain("REVIEW_NOT_CONFIRMED");
    }
    expect((await approve(id, { owner_words: " " })).isError).toBe(true);
    expect(await count("memories")).toBe(0);
  });

  it("直して承認すると、直した内容だけがWikiに入る", async () => {
    const id = await propose();
    expect((await approve(id, { edit: { title: "D1", body_md: "上限は200個" } })).isError).toBe(true);
    const edit = { title: "D1", body_md: "上限は200個", tags: ["infra", "d1"] };
    expect((await approve(id, { edit })).isError).toBe(false);
    expect(await findMemory(env.DB, "infra/d1")).toMatchObject({ ...edit, updated_by: "owner（codex経由）" });
    expect(await getProposal(env.DB, id)).toMatchObject({
      proposed_body_md: "上限は100個",
      review_note: "チャットで直して承認: 「これは承認」",
    });
  });

  it("更新では違いと注意点を見せ、読んだあとで記事が変わったら承認しない", async () => {
    await approveProposal(env.DB, await propose({ body_md: "一行目\n二行目\n三行目" }), "owner", NOW);
    const update = { action: "update", base_version: 1 };
    const id = await propose({ ...update, body_md: "一行目" });
    const seen = await read(id);
    expect(seen).toMatchObject({ warning: "本文が半分以下になります", current_version: 1 });
    expect(seen.changes).toContain("- 二行目");

    await approveProposal(env.DB, await propose({ ...update, body_md: "別の更新" }), "owner", NOW);
    expect((await approve(id, { confirm_code: seen.confirm_code })).text).toContain("STALE_PROPOSAL");
    expect(await listRevisions(env.DB, "infra/d1")).toHaveLength(2);
  });

  it("却下では言葉を残し、古くなった提案だけ根拠を編纂に戻す", async () => {
    await addLogs(["x"]);
    const log = (await env.DB.prepare("UPDATE interaction_logs SET processed_at = 1 RETURNING id").first<string>("id"))!;
    const processed = () => env.DB.prepare("SELECT processed_at FROM interaction_logs").first("processed_at");
    const source_refs = [{ type: "log", id: log }];
    const reject = (proposal_id: string, extra = {}) =>
      review("review_reject", { proposal_id, owner_words: "いらない", ...extra });

    const first = await propose({ source_refs });
    const stale = await propose({ source_refs });
    expect((await reject(first)).json()).toMatchObject({ status: "rejected", pending_total: 1 });
    expect(await getProposal(env.DB, first)).toMatchObject({ review_note: "チャットで却下: 「いらない」" });
    expect(await processed()).toBe(1);
    expect((await reject(first)).text).toContain("ALREADY_REVIEWED");

    await approveProposal(env.DB, await propose(), "owner", NOW);
    expect((await reject(stale)).isError).toBe(false);
    expect(await processed()).toBeNull();
  });
});

it("役割を足しても、今までのトークンがそのまま使える", async () => {
  await reset();
  const migrations = env.TEST_MIGRATIONS;
  const at = migrations.findIndex((m) => m.name.startsWith("0007"));
  await applyD1Migrations(env.DB, migrations.slice(0, at));
  await env.DB.prepare(
    `INSERT INTO api_tokens (id, agent_id, role, token_hash, description, created_at, last_used_at, revoked_at)
     VALUES ('a', 'codex', 'agent', ?1, 'メモ', 1, ?3, NULL), ('b', 'old', 'ingest', ?2, NULL, 1, 2, 3)`,
  ).bind(await sha256Hex("ach_a"), await sha256Hex("ach_b"), NOW).run();
  const rows = () => env.DB.prepare("SELECT * FROM api_tokens ORDER BY id").all().then((r) => r.results);
  const before = await rows();
  await applyD1Migrations(env.DB, migrations);
  expect(await rows()).toEqual(before);
  expect(await authenticateToken(env.DB, "ach_a", NOW)).toMatchObject({ agent_id: "codex", role: "agent" });
  expect(await authenticateToken(env.DB, "ach_b", NOW)).toBeNull();
});
