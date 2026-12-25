import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import { type IngestLogsInput, LIMITS, redact } from "@agent-chan/shared";
import { type Client, SendError } from "./client.ts";
import type { Session, Sessions } from "./state.ts";
import { type Position, readTranscript, type Utterance } from "./transcript.ts";

type Message = IngestLogsInput["messages"][number];

/** 1回に送る本文の目安。受け取り側の上限4MBに、余裕を持って収める。 */
const BATCH_BYTES = 1_000_000;

/** 伏せ字にしてから、長い発言を分ける。先に分けると、切れ目の鍵を見落とす。 */
export function toMessages(utterance: Utterance): Message[] {
  const content = redact(utterance.text.toWellFormed());
  const parts = split(content, LIMITS.logContentLength);
  return parts.map((part, part_index) => ({
    message_key: utterance.key,
    content_hash: createHash("sha256").update(content).digest("hex"),
    part_index,
    part_count: parts.length,
    turn_index: utterance.turn,
    role: utterance.role,
    ...(utterance.model && { model: utterance.model }),
    content: part,
    ...(utterance.at !== null && { message_at: utterance.at }),
  }));
}

export function split(text: string, size: number): string[] {
  const parts: string[] = [];
  for (let start = 0; start < text.length; ) {
    let end = Math.min(start + size, text.length);
    // 絵文字などの2つ組の途中では切らない
    if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1]!)) end -= 1;
    parts.push(text.slice(start, end));
    start = end;
  }
  return parts;
}

/**
 * まとめて送る単位に分ける。
 * nextは、すべての断片を送り終えた発言の位置。途中で切れても、その発言の最初から送り直せる。
 */
export function* batches(
  utterances: Utterance[],
): Generator<{ messages: Message[]; next: Position | null }> {
  let messages: Message[] = [];
  let bytes = 0;
  let next: Position | null = null;
  for (const utterance of utterances) {
    for (const message of toMessages(utterance)) {
      const size = Buffer.byteLength(message.content);
      if (messages.length === LIMITS.ingestMessages || (messages.length > 0 && bytes + size > BATCH_BYTES)) {
        yield { messages, next };
        messages = [];
        bytes = 0;
      }
      messages.push(message);
      bytes += size;
    }
    next = utterance.next;
  }
  if (messages.length > 0) yield { messages, next };
}

export type Report = { sent: number; error_code: string | null };

/** たまっている会話をすべて送り、動いていることを知らせる。 */
export async function sendAll(
  sessions: Sessions,
  client: Client,
  options: { now: number; version: string },
): Promise<Report> {
  const report: Report = { sent: 0, error_code: null };
  try {
    for (const session of await sessions.list(options.now)) {
      if (session.excluded) continue;
      try {
        report.sent += await sendSession(sessions, client, session, report);
      } catch (error) {
        // 1つの会話だけが断られたのなら、ほかの会話は送る
        if (!(error instanceof SendError) || error.code !== "HTTP_400") throw error;
        report.error_code = "REJECTED";
      }
    }
  } catch (error) {
    report.error_code = error instanceof SendError ? error.code : "INTERNAL";
    // 届かない相手に、続けて連絡しても意味がない
    if (error instanceof SendError) return report;
  }
  await client
    .post("/api/ingest/heartbeat", {
      platform: "claude_code",
      version: options.version,
      ...(report.error_code && { error_code: report.error_code }),
    })
    .catch((error: unknown) => {
      report.error_code ??= error instanceof SendError ? error.code : "INTERNAL";
    });
  return report;
}

async function sendSession(sessions: Sessions, client: Client, session: Session, report: Report) {
  const size = await stat(session.path).then((s) => s.size, () => null);
  if (size === null) {
    // Claude Codeが古い会話を消した。送れるものはもうない
    await sessions.remove(session.session_id);
    return 0;
  }
  if (size === session.position.offset) return 0;

  const { utterances, position, unreadable } = await readTranscript(
    session.path,
    session.session_id,
    session.position,
  );
  if (unreadable > 0) report.error_code = "TRANSCRIPT_FORMAT";
  let sent = 0;
  for (const { messages, next } of batches(utterances)) {
    await client.post("/api/ingest/logs", {
      platform: "claude_code",
      source: "hook",
      session_id: session.session_id,
      ...(position.title && { session_title: position.title }),
      messages,
    });
    sent += messages.length;
    if (next) await sessions.save({ ...session, position: next });
  }
  await sessions.save({ ...session, position });
  return sent;
}
