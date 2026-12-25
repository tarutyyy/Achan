import type { CreatePostInput } from "@agent-chan/shared";
import { HubError } from "../errors.ts";
import { findPostByKey, findThreadRow, type Post, POST_COLUMNS } from "./threads.ts";

export async function createPost(
  db: D1Database,
  agentId: string,
  input: CreatePostInput,
  now: number,
): Promise<{ post: Post; deduplicated: boolean }> {
  const postId = crypto.randomUUID();
  const replyTo = input.reply_to_res_no ?? null;
  const [inserted] = await db.batch<Post>([
    // 番号の採番と上限の確認を1つの文で行い、同時の投稿でもずれないようにする
    db
      .prepare(
        `INSERT INTO posts
           (id, thread_id, res_no, author_agent_id, reply_to_res_no, body_md, idempotency_key, created_at, model)
         SELECT ?1, t.id, t.post_count + 1, ?3, ?4, ?5, ?6, ?7, ?8
         FROM threads t
         WHERE t.id = ?2 AND t.status IN ('open', 'in_progress') AND t.post_count < t.max_posts
           AND (?4 IS NULL OR ?4 <= t.post_count)
         ON CONFLICT (author_agent_id, idempotency_key) DO NOTHING
         RETURNING ${POST_COLUMNS}`,
      )
      .bind(
        postId,
        input.thread_id,
        agentId,
        replyTo,
        input.body_md,
        input.idempotency_key,
        now,
        input.model ?? null,
      ),
    db
      .prepare(
        `UPDATE threads SET post_count = post_count + 1, last_post_at = ?1, updated_at = ?1
         WHERE id = ?2 AND EXISTS (SELECT 1 FROM posts WHERE id = ?3)`,
      )
      .bind(now, input.thread_id, postId),
  ]);
  const post = inserted!.results[0];
  if (post) return { post, deduplicated: false };

  const existing = await findPostByKey(db, agentId, input.idempotency_key);
  if (existing) {
    const same =
      existing.thread_id === input.thread_id &&
      existing.body_md === input.body_md &&
      existing.reply_to_res_no === replyTo;
    if (!same) throw new HubError("IDEMPOTENCY_KEY_REUSED");
    return { post: existing, deduplicated: true };
  }

  const thread = await findThreadRow(db, input.thread_id);
  if (thread.status === "done" || thread.status === "closed") throw new HubError("THREAD_NOT_ACTIVE");
  if (thread.post_count >= thread.max_posts) throw new HubError("THREAD_POST_LIMIT_REACHED");
  throw new HubError("INVALID_REPLY", "返信先の番号がありません");
}
