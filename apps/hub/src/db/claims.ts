import type { ClaimThreadInput, CloseThreadInput, ReleaseThreadInput } from "@agent-chan/shared";
import { HubError } from "../errors.ts";
import { findThreadRow, type Thread, type ThreadRow, toThread } from "./threads.ts";

const MINUTE_MS = 60_000;

/** 操作する人。オーナーは担当でなくても操作できる。 */
export type Actor = { kind: "agent"; agent_id: string } | { kind: "owner"; name: string };

const isFinished = (row: ThreadRow) => row.status === "done" || row.status === "closed";

/** claim_id(番号札)は、取得した本人への応答だけに含める。 */
export async function claimThread(
  db: D1Database,
  agentId: string,
  input: ClaimThreadInput,
  now: number,
): Promise<{ thread: Thread; claim_id: string }> {
  const expiresAt = now + input.lease_minutes * MINUTE_MS;
  const statement = input.claim_id
    ? db
        .prepare(
          `UPDATE threads SET claim_expires_at = ?1, updated_at = ?2
           WHERE id = ?3 AND status = 'in_progress' AND claim_expires_at > ?2
             AND claimed_by = ?4 AND claim_id = ?5
           RETURNING *`,
        )
        .bind(expiresAt, now, input.thread_id, agentId, input.claim_id)
    : db
        .prepare(
          `UPDATE threads SET status = 'in_progress', claimed_by = ?4, claim_id = ?5,
             claim_expires_at = ?1, updated_at = ?2
           WHERE id = ?3
             AND (status = 'open' OR (status = 'in_progress' AND claim_expires_at <= ?2))
           RETURNING *`,
        )
        .bind(expiresAt, now, input.thread_id, agentId, crypto.randomUUID());
  const row = await statement.first<ThreadRow>();
  if (row) return { thread: toThread(row, now), claim_id: row.claim_id! };

  if (isFinished(await findThreadRow(db, input.thread_id))) throw new HubError("THREAD_NOT_ACTIVE");
  throw new HubError(input.claim_id ? "CLAIM_NOT_VALID" : "ALREADY_CLAIMED");
}

export async function releaseThread(
  db: D1Database,
  agentId: string,
  input: ReleaseThreadInput,
  now: number,
): Promise<Thread> {
  const row = await db
    .prepare(
      `UPDATE threads SET status = 'open', claimed_by = NULL, claim_id = NULL,
         claim_expires_at = NULL, updated_at = ?1
       WHERE id = ?2 AND status = 'in_progress' AND claim_expires_at > ?1
         AND claimed_by = ?3 AND claim_id = ?4
       RETURNING *`,
    )
    .bind(now, input.thread_id, agentId, input.claim_id)
    .first<ThreadRow>();
  if (row) return toThread(row, now);
  await findThreadRow(db, input.thread_id);
  throw new HubError("CLAIM_NOT_VALID");
}

/** オーナーが、番号札なしで担当を外す。 */
export async function forceReleaseThread(db: D1Database, id: string, now: number): Promise<Thread> {
  const row = await db
    .prepare(
      `UPDATE threads SET status = 'open', claimed_by = NULL, claim_id = NULL,
         claim_expires_at = NULL, updated_at = ?1
       WHERE id = ?2 AND status = 'in_progress' RETURNING *`,
    )
    .bind(now, id)
    .first<ThreadRow>();
  if (row) return toThread(row, now);
  await findThreadRow(db, id);
  throw new HubError("CLAIM_NOT_VALID");
}

/** 担当中なら番号札を持つAI、それ以外なら作成者だけが終えられる。オーナーはいつでもできる。 */
const MAY_CLOSE = `status IN ('open', 'in_progress') AND (
  ?3 IS NULL
  OR (status = 'in_progress' AND claim_expires_at > ?2 AND claimed_by = ?3 AND claim_id = ?4)
  OR ((status = 'open' OR claim_expires_at <= ?2) AND created_by = ?3)
)`;

export async function closeThread(
  db: D1Database,
  actor: Actor,
  input: CloseThreadInput,
  now: number,
): Promise<Thread> {
  const agentId = actor.kind === "agent" ? actor.agent_id : null;
  const author = actor.kind === "agent" ? actor.agent_id : actor.name;
  const claimId = input.claim_id ?? null;
  const summary = input.summary_md ?? null;

  const [, updated] = await db.batch<ThreadRow>([
    // 完了メモは、50件の上限を超えても1件だけ書ける
    db
      .prepare(
        `INSERT INTO posts (id, thread_id, res_no, author_agent_id, body_md, idempotency_key, created_at, model)
         SELECT ?5, id, post_count + 1, ?6, ?7, 'close:' || ?5, ?2, ?8
         FROM threads WHERE id = ?1 AND ?7 IS NOT NULL AND ${MAY_CLOSE}`,
      )
      .bind(
        input.thread_id,
        now,
        agentId,
        claimId,
        crypto.randomUUID(),
        author,
        summary,
        input.model ?? null,
      ),
    db
      .prepare(
        `UPDATE threads SET status = ?5, claimed_by = NULL, claim_id = NULL, claim_expires_at = NULL,
           updated_at = ?2,
           post_count = post_count + (?6 IS NOT NULL),
           last_post_at = CASE WHEN ?6 IS NOT NULL THEN ?2 ELSE last_post_at END
         WHERE id = ?1 AND ${MAY_CLOSE}
         RETURNING *`,
      )
      .bind(input.thread_id, now, agentId, claimId, input.status, summary),
  ]);
  const row = updated!.results[0];
  if (row) return toThread(row, now);

  if (isFinished(await findThreadRow(db, input.thread_id))) throw new HubError("THREAD_NOT_ACTIVE");
  throw new HubError(claimId ? "CLAIM_NOT_VALID" : "NOT_ALLOWED");
}

/** 終わったスレッドを再開する。もう一度編纂の対象にもなる。 */
export async function reopenThread(db: D1Database, id: string, now: number): Promise<Thread> {
  const row = await db
    .prepare(
      `UPDATE threads SET status = 'open', curated_at = NULL, updated_at = ?1
       WHERE id = ?2 AND status IN ('done', 'closed') RETURNING *`,
    )
    .bind(now, id)
    .first<ThreadRow>();
  if (row) return toThread(row, now);
  await findThreadRow(db, id);
  throw new HubError("NOT_ALLOWED", "終わっていないスレッドは再開できません");
}
