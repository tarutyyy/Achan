import type { CurationResultInput, SourceRef, UncuratedThreadsInput } from "@agent-chan/shared";
import { HubError } from "../errors.ts";
import { insertProposal } from "./proposals.ts";
import { type Post, POST_COLUMNS, type ThreadRow, toThread } from "./threads.ts";
import { decodeCursor, paginate } from "./util.ts";

export async function listUncuratedThreads(db: D1Database, input: UncuratedThreadsInput, now: number) {
  const after = input.cursor ? decodeCursor(input.cursor) : { at: -1, id: "" };
  const { results } = await db
    .prepare(
      `SELECT * FROM threads
       WHERE curated_at IS NULL AND status IN ('done', 'closed') AND (updated_at, id) > (?1, ?2)
       ORDER BY updated_at, id LIMIT ?3`,
    )
    .bind(after.at, after.id, input.limit + 1)
    .all<ThreadRow>();
  const page = paginate(results, input.limit, (row) => ({ at: row.updated_at, id: row.id }));

  const posts = await db
    .prepare(
      `SELECT ${POST_COLUMNS} FROM posts
       WHERE thread_id IN (SELECT value FROM json_each(?1)) ORDER BY thread_id, res_no`,
    )
    .bind(JSON.stringify(page.items.map((row) => row.id)))
    .all<Post>();
  const byThread = Map.groupBy(posts.results, (post) => post.thread_id);
  return {
    threads: page.items.map((row) => ({ ...toThread(row, now), posts: byThread.get(row.id) ?? [] })),
    next_cursor: page.next_cursor,
  };
}

const TABLES = { log: "interaction_logs", post: "posts", thread: "threads" } as const;

/** 根拠にした記録が、実在することを確かめる。 */
export async function assertRefsExist(db: D1Database, refs: SourceRef[]) {
  for (const type of ["log", "post", "thread"] as const) {
    const ids = [...new Set(refs.filter((ref) => ref.type === type).map((ref) => ref.id))];
    if (ids.length === 0) continue;
    const found = await db
      .prepare(`SELECT count(*) AS n FROM ${TABLES[type]} WHERE id IN (SELECT value FROM json_each(?1))`)
      .bind(JSON.stringify(ids))
      .first<number>("n");
    if (found !== ids.length) throw new HubError("INVALID_INPUT", "source_refsに存在しないIDがあります");
  }
}

/** 未処理の材料と、置き換える自分の案が、指定した件数ぶん残っているか。 */
const remaining = `
  (SELECT count(*) FROM interaction_logs
   WHERE processed_at IS NULL AND id IN (SELECT value FROM json_each(?1))) = ?2
  AND (SELECT count(*) FROM threads
   WHERE curated_at IS NULL AND status IN ('done', 'closed')
     AND id IN (SELECT value FROM json_each(?3))) = ?4
  AND (SELECT count(*) FROM memory_proposals
   WHERE status = 'pending' AND created_by = ?7
     AND id IN (SELECT value FROM json_each(?5))) = ?6`;

/**
 * 更新案の登録と「処理済み」の記録を、まとめて行う。
 * どれか1つでも処理済みなら全体をやめ、同じ材料から提案が二重に作られるのを防ぐ。
 * 置き換える案が先に審査されていた場合も、全体をやめて次の回に任せる。
 */
export async function applyCuration(
  db: D1Database,
  agentId: string,
  input: CurationResultInput,
  now: number,
): Promise<{ proposal_ids: string[] }> {
  await assertRefsExist(db, input.proposals.flatMap((proposal) => proposal.source_refs));
  const logIds = [...new Set(input.processed_log_ids)];
  const threadIds = [...new Set(input.processed_thread_ids)];
  const replacedIds = [...new Set(input.replaced_proposal_ids)];
  const logsJson = JSON.stringify(logIds);
  const threadsJson = JSON.stringify(threadIds);
  const replacedJson = JSON.stringify(replacedIds);
  const targets = [
    logsJson,
    logIds.length,
    threadsJson,
    threadIds.length,
    replacedJson,
    replacedIds.length,
    agentId,
  ];

  let results: D1Result<{ id: string }>[];
  try {
    results = await db.batch<{ id: string }>([
      // 条件を満たさなければ、わざとjson()を失敗させてbatch全体を取り消す
      db.prepare(`SELECT CASE WHEN ${remaining} THEN 1 ELSE json('ALREADY_PROCESSED') END`).bind(...targets),
      ...input.proposals.map((proposal) => insertProposal(db, proposal, { agent_id: agentId }, now)),
      // 同じ発言の古い版も、二度と材料にしない
      db
        .prepare(
          `UPDATE interaction_logs SET processed_at = ?2
           WHERE processed_at IS NULL AND (platform, session_id, message_key) IN (
             SELECT platform, session_id, message_key FROM interaction_logs
             WHERE id IN (SELECT value FROM json_each(?1)))
             AND (id IN (SELECT value FROM json_each(?1)) OR EXISTS (
               SELECT 1 FROM interaction_logs done
               WHERE done.id IN (SELECT value FROM json_each(?1))
                 AND done.platform = interaction_logs.platform
                 AND done.session_id = interaction_logs.session_id
                 AND done.message_key = interaction_logs.message_key
                 AND done.content_hash <> interaction_logs.content_hash
                 AND done.seq > interaction_logs.seq))`,
        )
        .bind(logsJson, now),
      db
        .prepare("UPDATE threads SET curated_at = ?2 WHERE id IN (SELECT value FROM json_each(?1))")
        .bind(threadsJson, now),
      db
        .prepare(
          `UPDATE memory_proposals
           SET status = 'rejected', reviewed_by = ?2, reviewed_at = ?3, review_note = '新しい案に置き換えました'
           WHERE status = 'pending' AND created_by = ?2 AND id IN (SELECT value FROM json_each(?1))`,
        )
        .bind(replacedJson, agentId, now),
    ]);
  } catch (error) {
    const intact = await db.prepare(`SELECT ${remaining} AS ok`).bind(...targets).first<number>("ok");
    if (!intact) throw new HubError("ALREADY_PROCESSED");
    throw error;
  }
  return {
    proposal_ids: results.slice(1, 1 + input.proposals.length).flatMap((r) => r.results.map((row) => row.id)),
  };
}
