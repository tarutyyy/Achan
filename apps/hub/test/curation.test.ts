import {
  type CurationResultInput,
  curationResultInput,
  type SearchLogsInput,
  searchLogsInput,
  uncuratedThreadsInput,
  unprocessedLogsInput,
} from "@agent-chan/shared";
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { closeThread, reopenThread } from "../src/db/claims.ts";
import { applyCuration, listUncuratedThreads } from "../src/db/curation.ts";
import { listUnprocessedLogs, searchLogs } from "../src/db/logs.ts";
import { rejectProposal } from "../src/db/proposals.ts";
import { addLogs, addPost, count, newThread, NOW } from "./helpers.ts";

const search = (query: string, input: Partial<SearchLogsInput> = {}) =>
  searchLogs(env.DB, searchLogsInput.parse({ query, ...input }));
const unprocessed = (cursor?: string) =>
  listUnprocessedLogs(env.DB, unprocessedLogsInput.parse(cursor ? { cursor, limit: 2 } : {}));
const uncurated = () => listUncuratedThreads(env.DB, uncuratedThreadsInput.parse({}), NOW);
const curate = (input: Partial<CurationResultInput>) =>
  applyCuration(
    env.DB,
    "curator",
    curationResultInput.parse({ proposals: [], processed_log_ids: [], processed_thread_ids: [], ...input }),
    NOW,
  );
const proposal = (type: "log" | "post" | "thread", id: string) => ({
  action: "create" as const,
  target_slug: "infra/d1",
  title: "D1",
  body_md: "本文",
  tags: [],
  rationale: "決定",
  source_refs: [{ type, id }],
});
const finishedThread = async () => {
  const { thread } = await newThread();
  await addPost(thread.id);
  await closeThread(env.DB, { kind: "owner", name: "owner" }, { thread_id: thread.id, status: "done" }, NOW + 5);
  return thread.id;
};

describe("対話ログの検索", () => {
  it("新しい順に、抜粋だけを返す", async () => {
    await addLogs([`${"前".repeat(300)}データベースの話`, "返事"], { session_title: "設計の相談" });
    await addLogs(["データベースの続き"], { session_id: "s2", platform: "codex" });
    const { logs } = await search("データベース");
    expect(logs.map((l) => l.session_id)).toEqual(["s2", "s1"]);
    expect(logs[1]?.snippet.length).toBeLessThan(170);
    expect((await search("データベース 続き")).logs).toHaveLength(1);
    expect((await search("設計の相談")).logs).toHaveLength(2);
    expect((await search("データベース", { platform: "codex" })).logs).toHaveLength(1);
  });

  it("続きを読める", async () => {
    await addLogs(["共通の話1", "共通の話2", "共通の話3"]);
    const first = await search("共通の話", { limit: 2 });
    const second = await search("共通の話", { limit: 2, cursor: first.next_cursor! });
    expect([...first.logs, ...second.logs].map((l) => l.turn_index)).toEqual([2, 1, 0]);
    expect(second.next_cursor).toBeNull();
  });

  it("短い語だけの検索を断る", async () => {
    await expect(search("設計")).rejects.toMatchObject({ code: "QUERY_TOO_SHORT" });
  });

  it("書き直された発言の古い版と、本文を消したログは出ない", async () => {
    await addLogs(["共通の話、途中"]);
    await addLogs(["共通の話、完成"]);
    expect((await search("共通の話")).logs.map((l) => l.snippet)).toEqual(["共通の話、完成"]);
    await env.DB.prepare("UPDATE interaction_logs SET content = ''").run();
    expect((await search("共通の話")).logs).toEqual([]);
  });
});

describe("編纂の材料", () => {
  it("未処理のログを、会話の順に漏れなく返す", async () => {
    await addLogs(["1", "2", "3"]);
    const all = (await unprocessed()).logs.map((l) => l.content);
    expect(all).toEqual(["1", "2", "3"]);
    const rest = await unprocessed("0:seq");
    expect(rest.logs.map((l) => l.content)).toEqual(["1", "2"]);
    expect((await unprocessed(rest.next_cursor!)).logs.map((l) => l.content)).toEqual(["3"]);
  });

  it("対象外のログと、書き直された発言の古い版は含めない", async () => {
    await addLogs(["昔の会話"], { session_id: "old", skip_curation: true });
    await addLogs(["途中"]);
    await addLogs(["完成"]);
    expect((await unprocessed()).logs.map((l) => l.content)).toEqual(["完成"]);
  });

  it("終わったスレッドだけを、投稿と一緒に返す", async () => {
    await newThread();
    const id = await finishedThread();
    const { threads } = await uncurated();
    expect(threads.map((t) => t.id)).toEqual([id]);
    expect(threads[0]?.posts.map((p) => p.res_no)).toEqual([1, 2]);
  });
});

describe("編纂結果の登録", () => {
  it("更新案の登録と、処理済みの記録を一緒に行う", async () => {
    await addLogs(["1", "2"]);
    const threadId = await finishedThread();
    const ids = (await unprocessed()).logs.map((l) => l.id);
    const { proposal_ids } = await curate({
      proposals: [proposal("log", ids[0]!)],
      processed_log_ids: ids,
      processed_thread_ids: [threadId],
    });
    expect(proposal_ids).toHaveLength(1);
    expect((await unprocessed()).logs).toEqual([]);
    expect((await uncurated()).threads).toEqual([]);
  });

  it("提案がなくても、処理済みにできる", async () => {
    await addLogs(["雑談"]);
    await curate({ processed_log_ids: (await unprocessed()).logs.map((l) => l.id) });
    expect((await unprocessed()).logs).toEqual([]);
  });

  it("1件でも処理済みなら、何も登録せず、残りの材料も失わない", async () => {
    await addLogs(["1", "2"]);
    const [a, b] = (await unprocessed()).logs.map((l) => l.id);
    await curate({ processed_log_ids: [a!] });
    await expect(
      curate({ proposals: [proposal("log", b!)], processed_log_ids: [a!, b!] }),
    ).rejects.toMatchObject({ code: "ALREADY_PROCESSED" });
    expect(await count("memory_proposals")).toBe(0);
    expect((await unprocessed()).logs.map((l) => l.id)).toEqual([b]);
  });

  it("同時に送っても、提案は二重にならない", async () => {
    await addLogs(["1"]);
    const [id] = (await unprocessed()).logs.map((l) => l.id);
    const input = { proposals: [proposal("log", id!)], processed_log_ids: [id!] };
    const results = await Promise.allSettled([curate(input), curate(input), curate(input)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await count("memory_proposals")).toBe(1);
  });

  it("存在しない根拠と、終わっていないスレッドを断る", async () => {
    await expect(curate({ proposals: [proposal("log", "nothing")] })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    const { thread } = await newThread();
    await expect(curate({ processed_thread_ids: [thread.id] })).rejects.toMatchObject({ code: "ALREADY_PROCESSED" });
  });

  it("古い版も一緒に処理済みにするが、読んだあとに届いた新しい版は残す", async () => {
    await addLogs(["版1"]);
    await addLogs(["版2"]);
    const [read] = (await unprocessed()).logs;
    await addLogs(["版3"]);
    await curate({ processed_log_ids: [read!.id] });
    expect((await unprocessed()).logs.map((l) => l.content)).toEqual(["版3"]);
    const left = await env.DB.prepare("SELECT content FROM interaction_logs WHERE processed_at IS NULL").all();
    expect(left.results).toEqual([{ content: "版3" }]);
  });

  it("却下するときに、根拠を編纂の対象へ戻せる", async () => {
    await addLogs(["1", "2"]);
    const threadId = await finishedThread();
    const [a, b] = (await unprocessed()).logs.map((l) => l.id);
    const refs = [
      { type: "log" as const, id: a! },
      { type: "thread" as const, id: threadId },
    ];
    const { proposal_ids } = await curate({
      proposals: [{ ...proposal("log", a!), source_refs: refs }, proposal("log", b!)],
      processed_log_ids: [a!, b!],
      processed_thread_ids: [threadId],
    });
    await rejectProposal(env.DB, proposal_ids[1]!, "owner", {}, NOW);
    expect((await unprocessed()).logs).toEqual([]);

    await rejectProposal(env.DB, proposal_ids[0]!, "owner", { requeue: true }, NOW);
    expect((await unprocessed()).logs.map((l) => l.id)).toEqual([a]);
    expect((await uncurated()).threads.map((t) => t.id)).toEqual([threadId]);
  });

  it("再開して終え直したスレッドは、もう一度材料になる", async () => {
    const id = await finishedThread();
    await curate({ processed_thread_ids: [id] });
    await reopenThread(env.DB, id, NOW + 6);
    await closeThread(env.DB, { kind: "owner", name: "owner" }, { thread_id: id, status: "done" }, NOW + 7);
    expect((await uncurated()).threads).toHaveLength(1);
  });
});
