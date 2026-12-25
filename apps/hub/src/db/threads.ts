import {
  type CreateThreadInput,
  type GetThreadInput,
  LIMITS,
  type ListThreadsInput,
  type ThreadStatus,
} from "@agent-chan/shared";
import { HubError } from "../errors.ts";
import { decodeCursor, paginate } from "./util.ts";

export type ThreadRow = {
  id: string;
  board_slug: string;
  title: string;
  status: ThreadStatus;
  created_by: string;
  claimed_by: string | null;
  claim_id: string | null;
  claim_expires_at: number | null;
  post_count: number;
  max_posts: number;
  wiki_refs_json: string;
  created_at: number;
  updated_at: number;
  last_post_at: number;
  curated_at: number | null;
};

export type Post = {
  id: string;
  thread_id: string;
  res_no: number;
  author_agent_id: string;
  model: string | null;
  reply_to_res_no: number | null;
  body_md: string;
  created_at: number;
};

export type Thread = ReturnType<typeof toThread>;

export const POST_COLUMNS =
  "id, thread_id, res_no, author_agent_id, model, reply_to_res_no, body_md, created_at";

/** 期限切れの担当は、誰でも引き継げる「open」として見せる。claim_idは外に出さない。 */
export function toThread(row: ThreadRow, now: number) {
  const { claim_id: _, wiki_refs_json, ...rest } = row;
  const expired = row.status === "in_progress" && (row.claim_expires_at ?? 0) <= now;
  return {
    ...rest,
    ...(expired && { status: "open" as const, claimed_by: null, claim_expires_at: null }),
    wiki_refs: JSON.parse(wiki_refs_json) as string[],
  };
}

export async function findThreadRow(db: D1Database, id: string): Promise<ThreadRow> {
  const row = await db.prepare("SELECT * FROM threads WHERE id = ?1").bind(id).first<ThreadRow>();
  if (!row) throw new HubError("NOT_FOUND");
  return row;
}

export function findPostByKey(db: D1Database, agentId: string, key: string): Promise<Post | null> {
  return db
    .prepare(
      `SELECT ${POST_COLUMNS} FROM posts WHERE author_agent_id = ?1 AND idempotency_key = ?2`,
    )
    .bind(agentId, key)
    .first<Post>();
}

async function findCreatedThread(db: D1Database, agentId: string, input: CreateThreadInput) {
  const post = await findPostByKey(db, agentId, input.idempotency_key);
  if (!post) return null;
  const row = await findThreadRow(db, post.thread_id);
  const same =
    post.res_no === 1 &&
    post.body_md === input.body_md &&
    row.board_slug === input.board_slug &&
    row.title === input.title &&
    row.wiki_refs_json === JSON.stringify(input.wiki_refs);
  if (!same) throw new HubError("IDEMPOTENCY_KEY_REUSED");
  return { row, post };
}

export async function createThread(
  db: D1Database,
  agentId: string,
  input: CreateThreadInput,
  now: number,
): Promise<{ thread: Thread; post: Post; deduplicated: boolean }> {
  const board = await db
    .prepare("SELECT 1 FROM boards WHERE slug = ?1")
    .bind(input.board_slug)
    .first();
  if (!board) throw new HubError("NOT_FOUND", "その板はありません");

  const threadId = crypto.randomUUID();
  try {
    const [threads, posts] = await db.batch([
      db
        .prepare(
          `INSERT INTO threads
             (id, board_slug, title, created_by, post_count, max_posts, wiki_refs_json,
              created_at, updated_at, last_post_at)
           VALUES (?1, ?2, ?3, ?4, 1, ${LIMITS.postsPerThread}, ?5, ?6, ?6, ?6) RETURNING *`,
        )
        .bind(threadId, input.board_slug, input.title, agentId, JSON.stringify(input.wiki_refs), now),
      db
        .prepare(
          `INSERT INTO posts (id, thread_id, res_no, author_agent_id, body_md, idempotency_key, created_at, model)
           VALUES (?1, ?2, 1, ?3, ?4, ?5, ?6, ?7) RETURNING ${POST_COLUMNS}`,
        )
        .bind(
          crypto.randomUUID(),
          threadId,
          agentId,
          input.body_md,
          input.idempotency_key,
          now,
          input.model ?? null,
        ),
    ]);
    const row = threads!.results[0] as ThreadRow;
    return { thread: toThread(row, now), post: posts!.results[0] as Post, deduplicated: false };
  } catch (error) {
    // 同じキーの再送なら、batch全体が取り消されて最初のスレが残っている
    const existing = await findCreatedThread(db, agentId, input);
    if (!existing) throw error;
    return { thread: toThread(existing.row, now), post: existing.post, deduplicated: true };
  }
}

export async function listThreads(db: D1Database, input: ListThreadsInput, now: number) {
  const conditions: string[] = [];
  const params: (string | number)[] = [];
  const bind = (value: string | number) => `?${params.push(value)}`;

  if (input.board_slug) conditions.push(`board_slug = ${bind(input.board_slug)}`);
  const expired = () => `(status = 'in_progress' AND claim_expires_at <= ${bind(now)})`;
  if (input.status === "open") conditions.push(`(status = 'open' OR ${expired()})`);
  else if (input.status) conditions.push(`status = ${bind(input.status)} AND NOT ${expired()}`);
  if (input.since !== undefined) {
    // 期限が切れたスレは更新時刻が変わらないため、切れた時刻でも拾う
    const since = bind(input.since);
    conditions.push(`(updated_at >= ${since} OR (${expired()} AND claim_expires_at >= ${since}))`);
  }
  if (input.cursor) {
    const { at, id } = decodeCursor(input.cursor);
    conditions.push(`(updated_at, id) < (${bind(at)}, ${bind(id)})`);
  }

  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const { results } = await db
    .prepare(
      `SELECT * FROM threads ${where}
       ORDER BY updated_at DESC, id DESC LIMIT ${bind(input.limit + 1)}`,
    )
    .bind(...params)
    .all<ThreadRow>();
  const page = paginate(results, input.limit, (row) => ({ at: row.updated_at, id: row.id }));
  return {
    threads: page.items.map((row) => toThread(row, now)),
    next_cursor: page.next_cursor,
  };
}

export async function getThread(db: D1Database, input: GetThreadInput, now: number) {
  const row = await findThreadRow(db, input.thread_id);
  const { results } = await db
    .prepare(
      `SELECT ${POST_COLUMNS} FROM posts WHERE thread_id = ?1 AND res_no >= ?2
       ORDER BY res_no LIMIT ?3`,
    )
    .bind(input.thread_id, input.from_res_no, input.limit + 1)
    .all<Post>();
  return {
    thread: toThread(row, now),
    posts: results.slice(0, input.limit),
    next_res_no: results[input.limit]?.res_no ?? null,
  };
}
