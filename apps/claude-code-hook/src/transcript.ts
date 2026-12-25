import { open } from "node:fs/promises";
import { LIMITS, redact } from "@agent-chan/shared";

/** 会話ファイルをどこまで読んだか。ファイルは末尾に追記されるだけなので、続きから読める。 */
export type Position = { offset: number; turn: number; title: string | null };

export type Utterance = {
  key: string;
  turn: number;
  role: "user" | "assistant";
  text: string;
  /** 発言したAIのモデル名。 */
  model?: string;
  at: number | null;
  /** この発言まで送り終えたときの、次に読む位置。 */
  next: Position;
};

export const START: Position = { offset: 0, turn: 0, title: null };

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * 前回の続きから、利用者とAIの発言だけを取り出す。
 * 書きかけの行は読まずに残し、次回に回す。
 */
export async function readTranscript(path: string, sessionId: string, from: Position) {
  const file = await open(path);
  try {
    const { size } = await file.stat();
    // 短くなっていたら作り直されたとみなし、最初から読む。二重に送っても受け取り側が省く
    let position = size < from.offset ? START : from;
    const buffer = Buffer.alloc(size - position.offset);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, position.offset);
    const start = position.offset;
    const utterances: Utterance[] = [];
    // 行は読めたのに、発言の形が想定と違う数。Claude Codeの形式が変わった印になる
    let unreadable = 0;

    for (let head = 0; ; ) {
      const end = buffer.subarray(0, bytesRead).indexOf(0x0a, head);
      if (end === -1) break;
      const line = parse(buffer.toString("utf8", head, end));
      head = end + 1;
      position = { ...position, offset: start + head };
      // 書き込みの途中で終了すると壊れた行が残る。その行だけを飛ばす
      if (line === null) continue;
      const title = readTitle(line);
      if (title) position = { ...position, title };
      // 引き継いだ会話には、元の会話の発言が元のIDのまま入っている
      if (typeof line.sessionId === "string" && line.sessionId !== sessionId) continue;

      const found = readUtterance(line);
      if (found === "unreadable") unreadable += 1;
      if (found === null || found === "unreadable") continue;
      const turn = position.turn;
      position = { ...position, turn: turn + 1, title: position.title ?? firstLine(found) };
      utterances.push({
        key: String(line.uuid),
        turn,
        ...found,
        at: Date.parse(String(line.timestamp)) || null,
        next: position,
      });
    }
    return { utterances, position, unreadable };
  } finally {
    await file.close();
  }
}

function parse(line: string): Json | null {
  if (line.trim() === "") return {};
  try {
    const value: unknown = JSON.parse(line);
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
}

function readTitle(line: Json): string | null {
  const title =
    line.type === "custom-title" ? line.customTitle : line.type === "ai-title" ? line.aiTitle : null;
  return typeof title === "string" && title.trim() ? toTitle(title, 200) : null;
}

const firstLine = ({ role, text }: { role: string; text: string }) =>
  role === "user" ? toTitle(text.trim().split("\n")[0]!, 60) : null;

/** 先に切ると、途中で切れた鍵を見落とす。必ず伏せ字にしてから切る。 */
const toTitle = (text: string, max: number) => redact(text.trim()).slice(0, max).toWellFormed();

type Found = { role: "user" | "assistant"; text: string; model?: string };

function readUtterance(line: Json): Found | "unreadable" | null {
  if (line.isSidechain === true) return null;
  if (line.type === "attachment") return readQueued(line);
  if (line.type !== "user" && line.type !== "assistant") return null;
  if (line.isMeta === true || line.isCompactSummary === true) return null;
  if (line.type === "user" && !isHuman(line.origin)) return null;

  const content = isObject(line.message) ? readContent(line.message.content) : undefined;
  if (content === undefined || typeof line.uuid !== "string") return "unreadable";
  const text = line.type === "user" ? cleanUserText(content) : content;
  if (!text.trim()) return null;
  const model = line.type === "assistant" && isObject(line.message) ? readModel(line.message.model) : null;
  return { role: line.type, text, ...(model && { model }) };
}

/** エラーの表示など、Claude Code自身が作った発言は <synthetic> になっている。モデル名とみなさない。 */
const readModel = (model: unknown): string | null =>
  typeof model === "string" && model.length <= LIMITS.modelLength && /^[\w.:@/[\]-]+$/.test(model) ? model : null;

/** AIの作業中に送った発言は、別の種類の行として保存される。 */
function readQueued(line: Json): Found | "unreadable" | null {
  const attachment = line.attachment;
  if (!isObject(attachment) || attachment.type !== "queued_command") return null;
  if (attachment.commandMode !== "prompt" || attachment.isMeta === true) return null;
  if (!isHuman(attachment.origin)) return null;
  const content = readContent(attachment.prompt);
  if (content === undefined || typeof line.uuid !== "string") return "unreadable";
  const text = cleanUserText(content);
  return text.trim() ? { role: "user", text } : null;
}

/** 自動の通知やほかのAIからの連絡は、利用者の発言として扱わない。 */
const isHuman = (origin: unknown) => !isObject(origin) || origin.kind === "human";

/** 発言の文字だけを取り出す。道具の実行結果と、AIの思考は含めない。 */
function readContent(content: unknown): string | undefined {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return undefined;
  return content
    .filter(isObject)
    .map((block) => {
      if (block.type === "text" && typeof block.text === "string") return block.text;
      return block.type === "image" ? "[画像]" : "";
    })
    .filter((text) => text !== "")
    .join("\n\n");
}

/** Claude Codeが利用者の発言に足した目印を取り除く。 */
function cleanUserText(text: string): string {
  if (/^\s*<local-command-(stdout|stderr|caveat)>/.test(text)) return "";
  if (/^\s*\[Request interrupted by user[^\]]*\]\s*$/.test(text)) return "";
  const command = /^\s*(?:<command-message>[^<]*<\/command-message>\s*)?<command-name>([^<]*)<\/command-name>/.exec(text);
  if (command) {
    const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(text)?.[1] ?? "";
    return `${command[1]} ${args}`.trim();
  }
  return text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "").trim();
}
