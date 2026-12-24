import type { ExclusionInput, IngestLogsInput } from "@agent-chan/shared";
import { HubError } from "../errors.ts";
import { sha256Hex } from "./util.ts";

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
        part_count, turn_index, role, content, message_at, received_at, skip_curation)
     SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15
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
