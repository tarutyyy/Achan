import { type SourceRef, speakerName, withModel } from "@agent-chan/shared";
import type { Log, Thread } from "./hub.ts";

/** 1回の推論に渡す量の目安。Claude Proの利用枠を、普段の作業と分け合うため。 */
export const BUDGET = { total: 100_000, item: 20_000 };

export type Material = {
  /** 推論に渡す文章。 */
  text: string;
  /** 文章の中の短い番号と、本当のIDの対応。長いIDを写し間違えるのを防ぐ。 */
  refs: Map<string, SourceRef>;
  log_ids: string[];
  thread_ids: string[];
};

/** 上限に収まる分だけを材料にする。入りきらない分は、次の回に残る。 */
export function buildMaterial(logs: Log[], threads: Thread[], budget = BUDGET): Material {
  const refs = new Map<string, SourceRef>();
  const items: string[] = [];
  let used = 0;
  const add = (ref: string, source: SourceRef, value: object) => {
    const text = JSON.stringify({ ref, ...value });
    if (items.length > 0 && used + text.length > budget.total) return false;
    items.push(text);
    used += text.length;
    refs.set(ref, source);
    return true;
  };

  const thread_ids: string[] = [];
  for (const [index, thread] of threads.entries()) {
    const posts = thread.posts.map((post) => ({
      no: post.res_no,
      by: withModel(post.author_agent_id, post.model),
      text: shorten(post.body_md, budget.item / 4),
    }));
    const value = { kind: "thread", title: thread.title, posts };
    if (!add(`T${index + 1}`, { type: "thread", id: thread.id }, value)) break;
    thread_ids.push(thread.id);
  }
  const log_ids: string[] = [];
  for (const [index, log] of logs.entries()) {
    const value = {
      kind: "log",
      session: log.session_title ?? log.session_id,
      turn: log.turn_index,
      by: log.role === "user" ? "利用者" : speakerName(log),
      text: shorten(log.content, budget.item),
    };
    if (!add(`L${index + 1}`, { type: "log", id: log.id }, value)) break;
    log_ids.push(log.id);
  }
  return { text: items.join("\n"), refs, log_ids, thread_ids };
}

/** 長い発言は、結論が出やすい最初と最後を残す。 */
export function shorten(text: string, max: number): string {
  if (text.length <= max) return text;
  const half = Math.floor(max / 2);
  const cut = text.length - half * 2;
  return `${text.slice(0, half)}\n…（${cut}文字を省略）…\n${text.slice(-half)}`.toWellFormed();
}
