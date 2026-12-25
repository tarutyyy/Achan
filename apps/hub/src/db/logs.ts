import {
  type AppendLogInput,
  type ExclusionInput,
  type GetLogSessionInput,
  type HeartbeatInput,
  type IngestLogsInput,
  LIMITS,
  type Platform,
  redact,
  type SearchLogsInput,
  type UnprocessedLogsInput,
} from "@agent-chan/shared";
import { HubError } from "../errors.ts";
import { ftsQuery, likePattern, parseQuery, snippet } from "./search.ts";
import { decodeCursor, encodeCursor, paginate, sha256Hex } from "./util.ts";

export type LogSource = "hook" | "import" | "mcp";
export type AppendLogsInput = Omit<IngestLogsInput, "source"> & { source: LogSource };

/**
 * 会話を保存する。
 * - まったく同じ発言は飛ばす
 * - 別の経路で保存済みの発言も飛ばす(書き出しと自動送信の二重記録を防ぐ)
 * - 除外した会話は保存しない
 */
export async function appendLogs(db: D1Database, input: AppendLogsInput, now: number) {
  for (const message of input.messages) {
    // 分割された発言のハッシュは全体に対するものなので、ここでは確かめられない
    if (message.part_count === 1 && (await sha256Hex(message.content)) !== message.content_hash) {
      throw new HubError("INVALID_INPUT", "content_hashが本文と一致しません");
    }
  }

  const statement = db.prepare(
    `INSERT INTO interaction_logs
       (id, platform, source, session_id, session_title, message_key, content_hash, part_index,
        part_count, turn_index, role, content, message_at, received_at, skip_curation, model)
     SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16
     WHERE NOT EXISTS (
         SELECT 1 FROM log_exclusions WHERE platform = ?2 AND session_id = ?4)
       AND NOT EXISTS (
         SELECT 1 FROM interaction_logs
         WHERE platform = ?2 AND session_id = ?4 AND message_key = ?6 AND source <> ?3)
     ON CONFLICT DO NOTHING
     RETURNING id`,
  );
  const results = await db.batch<{ id: string }>([
    ...input.messages.map((m) =>
      statement.bind(
        crypto.randomUUID(),
        input.platform,
        input.source,
        input.session_id,
        input.session_title ?? null,
        m.message_key,
        m.content_hash,
        m.part_index,
        m.part_count,
        m.turn_index,
        m.role,
        m.content,
        m.message_at ?? null,
        now,
        input.skip_curation ? 1 : 0,
        // 利用者の発言に、モデル名は付けない
        m.role === "assistant" ? (m.model ?? null) : null,
      ),
    ),
    db
      .prepare("SELECT 1 AS id FROM log_exclusions WHERE platform = ?1 AND session_id = ?2")
      .bind(input.platform, input.session_id),
  ]);
  const excluded = results.at(-1)!.results.length > 0;
  const inserted = results.slice(0, -1).filter((r) => r.results.length > 0).length;
  const rest = input.messages.length - inserted;
  return {
    inserted_count: inserted,
    skipped_count: excluded ? 0 : rest,
    excluded_count: excluded ? rest : 0,
  };
}

/** AIが自分で書いた記録を保存する。続きを書けるのは、自分が作った会話だけ。 */
export async function appendAgentLogs(
  db: D1Database,
  agentId: string,
  input: AppendLogInput,
  now: number,
) {
  const prefix = `mcp-${agentId}-`;
  const sessionId =
    input.session_id ??
    prefix + (await sha256Hex(`${agentId}\n${input.idempotency_key}`)).slice(0, 32);
  if (!sessionId.startsWith(prefix) || !/^[0-9a-f]{32}$/.test(sessionId.slice(prefix.length))) {
    throw new HubError("NOT_ALLOWED", "session_idには、自分がlog_appendで受け取った値を渡してください");
  }
  const messages = await Promise.all(
    input.messages.map(async ({ message_key, content, ...message }) => {
      const redacted = redact(content);
      return {
        ...message,
        message_key: message_key ?? `${message.turn_index}:${message.role}`,
        content: redacted,
        content_hash: await sha256Hex(redacted),
        part_index: 0,
        part_count: 1,
      };
    }),
  );
  if (new Set(messages.map((message) => message.message_key)).size < messages.length) {
    throw new HubError("INVALID_INPUT", "同じturn_indexとroleの発言は、1つにまとめるかmessage_keyで区別してください");
  }
  const result = await appendLogs(
    db,
    {
      platform: input.platform,
      source: "mcp",
      session_id: sessionId,
      ...(input.session_title && { session_title: redact(input.session_title) }),
      skip_curation: false,
      messages,
    },
    now,
  );
  return { session_id: sessionId, platform: input.platform, ...result };
}

/** これから届く分を保存しない。保存済みの分は消さない。 */
export async function excludeSession(db: D1Database, input: ExclusionInput, now: number) {
  await db
    .prepare(
      `INSERT INTO log_exclusions (platform, session_id, created_at) VALUES (?1, ?2, ?3)
       ON CONFLICT DO NOTHING`,
    )
    .bind(input.platform, input.session_id, now)
    .run();
}

/**
 * 会話の本文と題名を消し、これから届く分も保存しない。
 * 行は残すが、検索にも編纂にも出なくなる。
 */
export async function deleteSession(
  db: D1Database,
  input: ExclusionInput,
  now: number,
): Promise<number> {
  const [, deleted] = await db.batch([
    db
      .prepare(
        `INSERT INTO log_exclusions (platform, session_id, created_at) VALUES (?1, ?2, ?3)
         ON CONFLICT DO NOTHING`,
      )
      .bind(input.platform, input.session_id, now),
    db
      .prepare(
        `UPDATE interaction_logs
         SET content = '', session_title = NULL, archived_at = coalesce(archived_at, ?3),
           processed_at = coalesce(processed_at, ?3)
         WHERE platform = ?1 AND session_id = ?2 RETURNING id`,
      )
      .bind(input.platform, input.session_id, now),
  ]);
  return deleted!.results.length;
}

/** 退避済みの本文を消す。重複を見分けるため、行は残す。未処理のログには触れない。 */
export async function archiveLogs(db: D1Database, ids: string[], now: number): Promise<number> {
  const { results } = await db
    .prepare(
      `UPDATE interaction_logs SET content = '', archived_at = ?2
       WHERE id IN (SELECT value FROM json_each(?1)) AND archived_at IS NULL
         AND (processed_at IS NOT NULL OR skip_curation = 1)
       RETURNING id`,
    )
    .bind(JSON.stringify(ids), now)
    .all();
  return results.length;
}

/** 編纂係の稼働状況を、記録元と同じ表に入れるときの名前。 */
export const CURATOR = "curator";

export async function recordHeartbeat(
  db: D1Database,
  agentId: string,
  input: HeartbeatInput,
  now: number,
) {
  const errorCode = input.error_code ?? null;
  await db
    .prepare(
      `INSERT INTO ingest_status (agent_id, platform, version, last_seen_at, last_success_at, error_code)
       VALUES (?1, ?2, ?3, ?4, CASE WHEN ?5 IS NULL THEN ?4 END, ?5)
       ON CONFLICT (agent_id, platform) DO UPDATE SET
         version = excluded.version, last_seen_at = excluded.last_seen_at,
         last_success_at = coalesce(excluded.last_success_at, last_success_at),
         error_code = excluded.error_code`,
    )
    .bind(agentId, input.platform, input.version, now, errorCode)
    .run();
}

type LogRow = {
  seq: number;
  id: string;
  platform: Platform;
  source: LogSource;
  session_id: string;
  session_title: string | null;
  message_key: string;
  part_index: number;
  part_count: number;
  turn_index: number;
  role: "user" | "assistant";
  model: string | null;
  content: string;
  message_at: number | null;
  received_at: number;
};

/** 同じ発言に新しい版があれば、古い版は読ませない。 */
const IS_LATEST = `NOT EXISTS (
  SELECT 1 FROM interaction_logs newer
  WHERE newer.platform = l.platform AND newer.session_id = l.session_id
    AND newer.message_key = l.message_key AND newer.content_hash <> l.content_hash
    AND newer.seq > l.seq)`;

const seqPosition = (row: LogRow) => ({ at: row.seq, id: "seq" });

export async function searchLogs(db: D1Database, input: SearchLogsInput) {
  const terms = parseQuery(input.query);
  // 件数が多いため、索引を使えない短い語だけの検索は受け付けない
  if (terms.fts.length === 0) throw new HubError("QUERY_TOO_SHORT", "3文字以上の語を1つ以上入れてください");

  const params: (string | number)[] = [];
  const bind = (value: string | number) => `?${params.push(value)}`;
  const conditions = [`logs_fts MATCH ${bind(ftsQuery(terms.fts))}`, IS_LATEST];
  for (const term of terms.like) {
    const pattern = bind(likePattern(term));
    conditions.push(`(l.content LIKE ${pattern} ESCAPE '\\' OR l.session_title LIKE ${pattern} ESCAPE '\\')`);
  }
  if (input.platform) conditions.push(`l.platform = ${bind(input.platform)}`);
  if (input.since !== undefined) {
    conditions.push(`coalesce(l.message_at, l.received_at) >= ${bind(input.since)}`);
  }
  if (input.cursor) conditions.push(`l.seq < ${bind(decodeCursor(input.cursor).at)}`);

  const { results } = await db
    .prepare(
      `SELECT l.* FROM logs_fts JOIN interaction_logs l ON l.seq = logs_fts.rowid
       WHERE ${conditions.join(" AND ")} ORDER BY l.seq DESC LIMIT ${bind(input.limit + 1)}`,
    )
    .bind(...params)
    .all<LogRow>();
  const page = paginate(results, input.limit, seqPosition);
  return {
    logs: page.items.map((row) => ({
      id: row.id,
      platform: row.platform,
      source: row.source,
      session_id: row.session_id,
      session_title: row.session_title,
      turn_index: row.turn_index,
      role: row.role,
      model: row.model,
      at: row.message_at ?? row.received_at,
      snippet: snippet(row.content, terms),
    })),
    next_cursor: page.next_cursor,
  };
}

export async function listUnprocessedLogs(db: D1Database, input: UnprocessedLogsInput) {
  const after = input.cursor ? decodeCursor(input.cursor).at : 0;
  const { results } = await db
    .prepare(
      `SELECT l.* FROM interaction_logs l
       WHERE l.processed_at IS NULL AND l.skip_curation = 0 AND l.seq > ?1 AND ${IS_LATEST}
       ORDER BY l.seq LIMIT ?2`,
    )
    .bind(after, input.limit + 1)
    .all<LogRow>();
  const page = paginate(results, input.limit, seqPosition);
  return {
    logs: page.items.map((row) => ({
      id: row.id,
      platform: row.platform,
      source: row.source,
      session_id: row.session_id,
      session_title: row.session_title,
      message_key: row.message_key,
      part_index: row.part_index,
      part_count: row.part_count,
      turn_index: row.turn_index,
      role: row.role,
      model: row.model,
      content: row.content,
      message_at: row.message_at,
      received_at: row.received_at,
    })),
    next_cursor: page.next_cursor,
  };
}

type SessionRow = Pick<
  LogRow,
  "seq" | "id" | "source" | "session_title" | "turn_index" | "role" | "model" | "content" | "message_at"
> & { length: number };

/**
 * 1つの会話を順に読む。長い発言は途中で切り、続きの位置をcursorで返す。
 * 文字数はデータベースに合わせ、絵文字なども1文字と数える。
 */
export async function getLogSession(db: D1Database, input: GetLogSessionInput) {
  let start = { turn: input.from_turn, seq: 0, offset: 0 };
  if (input.cursor) {
    const { at, id } = decodeCursor(input.cursor);
    const match = /^(\d{1,15}):(\d{1,7})$/.exec(id);
    if (!match) throw new HubError("INVALID_CURSOR");
    start = { turn: at, seq: Number(match[1]), offset: Number(match[2]) };
  }
  const { results: rows } = await db
    .prepare(
      `SELECT l.seq, l.id, l.source, l.session_title, l.turn_index, l.role, l.model, l.message_at,
         length(l.content) AS length,
         substr(l.content, 1 + CASE WHEN l.seq = ?4 THEN ?5 ELSE 0 END, ?6) AS content
       FROM interaction_logs l
       WHERE l.platform = ?1 AND l.session_id = ?2 AND l.content <> ''
         AND (l.turn_index, l.seq) >= (?3, ?4) AND ${IS_LATEST}
       ORDER BY l.turn_index, l.seq LIMIT ?7`,
    )
    .bind(
      input.platform,
      input.session_id,
      start.turn,
      start.seq,
      start.offset,
      LIMITS.logSession.characters,
      input.limit + 1,
    )
    .all<SessionRow>();
  if (rows.length === 0 && start.turn === 0 && start.seq === 0) throw new HubError("NOT_FOUND");

  let remaining: number = LIMITS.logSession.characters;
  let next: string | null = null;
  const messages = [];
  for (const [index, row] of rows.entries()) {
    const offset = row.seq === start.seq ? start.offset : 0;
    const stopAt = (position: number) =>
      encodeCursor({ at: row.turn_index, id: `${row.seq}:${position}` });
    if (index === input.limit || remaining === 0) {
      next = stopAt(offset);
      break;
    }
    const content = [...row.content].slice(0, remaining);
    remaining -= content.length;
    const end = offset + content.length;
    messages.push({
      id: row.id,
      source: row.source,
      turn_index: row.turn_index,
      role: row.role,
      model: row.model,
      message_at: row.message_at,
      content: content.join(""),
      truncated: end < row.length,
    });
    if (end < row.length) {
      next = stopAt(end);
      break;
    }
  }
  return {
    platform: input.platform,
    session_id: input.session_id,
    session_title: rows.find((row) => row.session_title !== null)?.session_title ?? null,
    messages,
    next_cursor: next,
  };
}

/** 会話の一覧を、最後に届いた順に返す。索引だけで数え、本文は読まない。 */
export async function listLogSessions(
  db: D1Database,
  input: { platform?: Platform | undefined; before?: number | undefined; limit: number },
) {
  const { results } = await db
    .prepare(
      `SELECT l.platform, l.session_id, l.source, s.last_seq, s.message_count,
         coalesce(l.message_at, l.received_at) AS last_at, l.content = '' AS is_blank,
         (SELECT session_title FROM interaction_logs t
          WHERE t.platform = l.platform AND t.session_id = l.session_id AND t.session_title IS NOT NULL
          LIMIT 1) AS session_title
       FROM (
         SELECT max(seq) AS last_seq, count(*) AS message_count FROM interaction_logs
         WHERE ?1 IS NULL OR platform = ?1
         GROUP BY platform, session_id
         HAVING ?2 IS NULL OR max(seq) < ?2
         ORDER BY last_seq DESC LIMIT ?3
       ) s JOIN interaction_logs l ON l.seq = s.last_seq
       ORDER BY s.last_seq DESC`,
    )
    .bind(input.platform ?? null, input.before ?? null, input.limit + 1)
    .all<
      Pick<LogRow, "platform" | "session_id" | "source" | "session_title"> & {
        last_seq: number;
        message_count: number;
        last_at: number;
        is_blank: 0 | 1;
      }
    >();
  const sessions = results.slice(0, input.limit);
  return { sessions, next: results.length > input.limit ? sessions.at(-1)!.last_seq : null };
}

export type IngestStatus = {
  agent_id: string;
  platform: Platform;
  version: string;
  last_seen_at: number;
  last_success_at: number | null;
  error_code: string | null;
  is_stopped: boolean;
};

const HOUR_MS = 60 * 60_000;
const SILENT_MS = 7 * 24 * HOUR_MS;
/** 編纂係は1日1回動く。1回の失敗では騒がず、2日続けて来なければ知らせる。 */
const CURATOR_SILENT_MS = 50 * HOUR_MS;

/**
 * 記録元の状況を返す。
 * 使っていない日にも知らせないよう、同じサービスのAIがHubを使った形跡と比べる。
 */
export async function listIngestStatus(db: D1Database, now: number): Promise<IngestStatus[]> {
  const { results } = await db
    .prepare(
      `SELECT s.*, (SELECT max(t.last_used_at) FROM api_tokens t
         WHERE t.role = 'agent' AND t.agent_id = replace(s.platform, '_', '-')) AS used_at
       FROM ingest_status s ORDER BY s.agent_id, s.platform`,
    )
    .all<Omit<IngestStatus, "is_stopped"> & { used_at: number | null }>();
  return results.map(({ used_at, ...status }) => ({
    ...status,
    is_stopped:
      status.error_code !== null ||
      status.last_seen_at < now - (status.agent_id === CURATOR ? CURATOR_SILENT_MS : SILENT_MS) ||
      // 使い始めたばかりなら、まだ応答が終わっていないだけかもしれない
      (used_at !== null && used_at > status.last_seen_at + HOUR_MS && used_at < now - HOUR_MS),
  }));
}
