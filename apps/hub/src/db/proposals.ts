import type { ProposalInput, SourceRef } from "@agent-chan/shared";
import { HubError } from "../errors.ts";

type ProposalRow = {
  id: string;
  action: ProposalInput["action"];
  target_slug: string;
  base_version: number | null;
  proposed_title: string | null;
  proposed_body_md: string | null;
  proposed_tags_json: string;
  rationale: string;
  source_refs_json: string;
  status: "pending" | "approved" | "rejected";
  created_by: string;
  reviewed_by: string | null;
  review_op_id: string | null;
  review_note: string | null;
  idempotency_key: string | null;
  created_at: number;
  reviewed_at: number | null;
};

export type Proposal = ReturnType<typeof toProposal>;

function toProposal(row: ProposalRow) {
  const { review_op_id: _, idempotency_key: __, proposed_tags_json, source_refs_json, ...rest } = row;
  return {
    ...rest,
    proposed_tags: JSON.parse(proposed_tags_json) as string[],
    source_refs: JSON.parse(source_refs_json) as SourceRef[],
  };
}

async function findProposalRow(db: D1Database, id: string): Promise<ProposalRow> {
  const row = await db
    .prepare("SELECT * FROM memory_proposals WHERE id = ?1")
    .bind(id)
    .first<ProposalRow>();
  if (!row) throw new HubError("NOT_FOUND");
  return row;
}

export const getProposal = async (db: D1Database, id: string) =>
  toProposal(await findProposalRow(db, id));

export async function listPendingProposals(db: D1Database, limit: number): Promise<Proposal[]> {
  const { results } = await db
    .prepare(
      "SELECT * FROM memory_proposals WHERE status = 'pending' ORDER BY created_at, id LIMIT ?1",
    )
    .bind(limit)
    .all<ProposalRow>();
  return results.map(toProposal);
}

export async function countPendingProposals(db: D1Database): Promise<number> {
  const count = await db
    .prepare("SELECT count(*) AS n FROM memory_proposals WHERE status = 'pending'")
    .first<number>("n");
  return count ?? 0;
}

export type SubmitOptions = {
  agent_id: string;
  idempotency_key?: string;
  /** 承認待ちにできる件数。省略すると制限しない。 */
  pending_limit?: number;
};

export function insertProposal(
  db: D1Database,
  input: ProposalInput,
  options: SubmitOptions,
  now: number,
): D1PreparedStatement {
  const content = input.action === "delete" ? null : input;
  return db
    .prepare(
      `INSERT INTO memory_proposals
         (id, action, target_slug, base_version, proposed_title, proposed_body_md, proposed_tags_json,
          rationale, source_refs_json, created_by, idempotency_key, created_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12
       WHERE ?13 IS NULL OR ?13 > (
         SELECT count(*) FROM memory_proposals WHERE status = 'pending' AND created_by = ?10)
       ON CONFLICT (created_by, idempotency_key) DO NOTHING
       RETURNING *`,
    )
    .bind(
      crypto.randomUUID(),
      input.action,
      input.target_slug,
      input.action === "create" ? null : input.base_version,
      content?.title ?? null,
      content?.body_md ?? null,
      JSON.stringify(content?.tags ?? []),
      input.rationale,
      JSON.stringify(input.source_refs),
      options.agent_id,
      options.idempotency_key ?? null,
      now,
      options.pending_limit ?? null,
    );
}

/** 読んだ版が今の版と違えば、この時点で断る。最終的な確認は承認のときに行う。 */
export async function submitProposal(
  db: D1Database,
  input: ProposalInput,
  options: SubmitOptions,
  now: number,
): Promise<{ proposal: Proposal; deduplicated: boolean }> {
  const existing = await findByKey(db, options);
  if (existing) return { proposal: assertSame(existing, input), deduplicated: true };

  const version = await db
    .prepare("SELECT version FROM memories WHERE slug = ?1")
    .bind(input.target_slug)
    .first<number>("version");
  if (version !== (input.action === "create" ? null : input.base_version)) {
    throw new HubError("STALE_PROPOSAL", "Wikiの記事が、提案の前提と違っています");
  }

  const row = await insertProposal(db, input, options, now).first<ProposalRow>();
  if (row) return { proposal: toProposal(row), deduplicated: false };
  const raced = await findByKey(db, options);
  if (raced) return { proposal: assertSame(raced, input), deduplicated: true };
  throw new HubError("PROPOSAL_LIMIT_REACHED");
}

async function findByKey(db: D1Database, { agent_id, idempotency_key }: SubmitOptions) {
  if (idempotency_key === undefined) return null;
  return db
    .prepare("SELECT * FROM memory_proposals WHERE created_by = ?1 AND idempotency_key = ?2")
    .bind(agent_id, idempotency_key)
    .first<ProposalRow>();
}

function assertSame(row: ProposalRow, input: ProposalInput): Proposal {
  const same =
    row.action === input.action &&
    row.target_slug === input.target_slug &&
    row.base_version === (input.action === "create" ? null : input.base_version) &&
    (input.action === "delete" ||
      (row.proposed_title === input.title &&
        row.proposed_body_md === input.body_md &&
        row.proposed_tags_json === JSON.stringify(input.tags)));
  if (!same) throw new HubError("IDEMPOTENCY_KEY_REUSED");
  return toProposal(row);
}

/** オーナーが承認の前に直した内容。 */
export type ProposalEdit = { title: string; body_md: string; tags: string[] };

/**
 * 選んだ提案の承認とWikiへの反映を、まとめて行う。承認できた提案だけを返す。
 * batchは更新が0件でも続行するため、2文目以降は「この操作で承認した提案」だけを対象にする。
 * 件数によらず文の数を変えないのは、1回の要求で使える問い合わせの数に上限があるため。
 */
export async function approveProposals(
  db: D1Database,
  ids: string[],
  reviewer: string,
  now: number,
  edit?: ProposalEdit,
  note?: string,
): Promise<Proposal[]> {
  if (edit && ids.length !== 1) throw new Error("直して承認できるのは1件ずつです");
  const operationId = crypto.randomUUID();
  const approvedHere = "SELECT id FROM memory_proposals WHERE review_op_id = ?1";
  const [approved] = await db.batch<ProposalRow>([
    // 同じ記事への提案が重なったら、最も古いものだけを通す
    db
      .prepare(
        `UPDATE memory_proposals
         SET status = 'approved', reviewed_by = ?2, reviewed_at = ?3, review_op_id = ?4, review_note = ?5
         WHERE id IN (SELECT value FROM json_each(?1)) AND status = 'pending' AND (
           (action = 'create' AND NOT EXISTS (
             SELECT 1 FROM memories m WHERE m.slug = target_slug))
           OR (action IN ('update', 'delete') AND EXISTS (
             SELECT 1 FROM memories m WHERE m.slug = target_slug AND m.version = base_version)))
         AND NOT EXISTS (
           SELECT 1 FROM memory_proposals o
           WHERE o.id IN (SELECT value FROM json_each(?1))
             AND o.target_slug = memory_proposals.target_slug
             AND (o.status = 'pending' OR o.review_op_id = ?4)
             AND (o.created_at, o.id) < (memory_proposals.created_at, memory_proposals.id))
         RETURNING *`,
      )
      .bind(JSON.stringify(ids), reviewer, now, operationId, note ?? (edit ? "オーナーが直して承認しました" : null)),
    // 版番号は削除後も続ける。削除の版には、消す直前の内容を残す
    db
      .prepare(
        `INSERT INTO memory_revisions
           (id, memory_slug, version, action, title, body_md, tags_json, source_refs_json,
            change_summary, changed_by, proposal_id, created_at)
         SELECT lower(hex(randomblob(16))), p.target_slug,
           1 + coalesce((SELECT max(version) FROM memory_revisions WHERE memory_slug = p.target_slug), 0),
           p.action,
           CASE p.action WHEN 'delete' THEN m.title ELSE coalesce(?3, p.proposed_title) END,
           CASE p.action WHEN 'delete' THEN m.body_md ELSE coalesce(?4, p.proposed_body_md) END,
           CASE p.action WHEN 'delete' THEN m.tags_json ELSE coalesce(?5, p.proposed_tags_json) END,
           p.source_refs_json, p.rationale, coalesce(?6, p.created_by), p.id, ?2
         FROM memory_proposals p LEFT JOIN memories m ON m.slug = p.target_slug
         WHERE p.review_op_id = ?1`,
      )
      .bind(
        operationId,
        now,
        edit?.title ?? null,
        edit?.body_md ?? null,
        edit ? JSON.stringify(edit.tags) : null,
        edit ? reviewer : null,
      ),
    db
      .prepare(
        `INSERT INTO memories
           (slug, title, body_md, tags_json, version, source_refs_json, updated_by, created_at, updated_at)
         SELECT memory_slug, title, body_md, tags_json, version, source_refs_json, changed_by, ?2, ?2
         FROM memory_revisions WHERE action = 'create' AND proposal_id IN (${approvedHere})`,
      )
      .bind(operationId, now),
    db
      .prepare(
        `UPDATE memories
         SET title = r.title, body_md = r.body_md, tags_json = r.tags_json, version = r.version,
           source_refs_json = r.source_refs_json, updated_by = r.changed_by, updated_at = ?2
         FROM memory_revisions r
         WHERE r.action = 'update' AND memories.slug = r.memory_slug AND r.proposal_id IN (${approvedHere})`,
      )
      .bind(operationId, now),
    db
      .prepare(
        `DELETE FROM memories WHERE slug IN (
           SELECT memory_slug FROM memory_revisions
           WHERE action = 'delete' AND proposal_id IN (${approvedHere}))`,
      )
      .bind(operationId),
  ]);
  return approved!.results.map(toProposal);
}

/** 1件を承認する。承認できなければ、理由を添えて断る。 */
export async function approveProposal(
  db: D1Database,
  id: string,
  reviewer: string,
  now: number,
  edit?: ProposalEdit,
  note?: string,
): Promise<Proposal> {
  const [approved] = await approveProposals(db, [id], reviewer, now, edit, note);
  if (approved) return approved;
  const { status } = await findProposalRow(db, id);
  throw new HubError(status === "pending" ? "STALE_PROPOSAL" : "ALREADY_REVIEWED");
}

/** 次に見る承認待ちの提案。最後まで来たら、先頭に戻る。 */
export async function nextPendingId(
  db: D1Database,
  after: { id: string; created_at: number },
): Promise<string | null> {
  return db
    .prepare(
      `SELECT id FROM memory_proposals WHERE status = 'pending' AND id <> ?1
       ORDER BY (created_at, id) > (?2, ?1) DESC, created_at, id LIMIT 1`,
    )
    .bind(after.id, after.created_at)
    .first<string>("id");
}

/** requeueを付けると、根拠にした会話とスレッドを、もう一度編纂の対象に戻す。 */
export async function rejectProposal(
  db: D1Database,
  id: string,
  reviewer: string,
  options: { note?: string; requeue?: boolean },
  now: number,
): Promise<Proposal> {
  const operationId = crypto.randomUUID();
  const requeueId = options.requeue ? operationId : null;
  const refs = (type: SourceRef["type"]) =>
    `SELECT json_extract(r.value, '$.id')
     FROM memory_proposals p, json_each(p.source_refs_json) r
     WHERE p.review_op_id = ?1 AND json_extract(r.value, '$.type') = '${type}'`;
  const [rejected] = await db.batch<ProposalRow>([
    db
      .prepare(
        `UPDATE memory_proposals
         SET status = 'rejected', reviewed_by = ?2, reviewed_at = ?3, review_note = ?4, review_op_id = ?5
         WHERE id = ?1 AND status = 'pending' RETURNING *`,
      )
      .bind(id, reviewer, now, options.note ?? null, operationId),
    db
      .prepare(
        `UPDATE interaction_logs SET processed_at = NULL
         WHERE archived_at IS NULL AND id IN (${refs("log")})`,
      )
      .bind(requeueId),
    db
      .prepare(
        `UPDATE threads SET curated_at = NULL
         WHERE id IN (${refs("thread")})
            OR id IN (SELECT thread_id FROM posts WHERE id IN (${refs("post")}))`,
      )
      .bind(requeueId),
  ]);
  const row = rejected!.results[0];
  if (row) return toProposal(row);
  await findProposalRow(db, id);
  throw new HubError("ALREADY_REVIEWED");
}

export async function listRevisions(db: D1Database, slug: string) {
  const { results } = await db
    .prepare(
      `SELECT version, action, title, body_md, tags_json, change_summary, changed_by, created_at
       FROM memory_revisions WHERE memory_slug = ?1 ORDER BY version DESC`,
    )
    .bind(slug)
    .all<{
      version: number;
      action: ProposalInput["action"];
      title: string;
      body_md: string;
      tags_json: string;
      change_summary: string;
      changed_by: string;
      created_at: number;
    }>();
  return results.map(({ tags_json, ...row }) => ({ ...row, tags: JSON.parse(tags_json) as string[] }));
}
