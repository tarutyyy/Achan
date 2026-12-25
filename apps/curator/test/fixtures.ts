import type { Log, Pending, Thread } from "../src/hub.ts";

export const log = (n: number, content: string, extra: Partial<Log> = {}): Log => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  platform: "claude_code",
  source: "hook",
  session_id: "s1",
  session_title: "相談",
  message_key: `m${n}`,
  part_index: 0,
  part_count: 1,
  turn_index: n,
  role: "user",
  model: null,
  content,
  message_at: null,
  received_at: Date.parse("2026-12-24T03:00:00Z"),
  ...extra,
});

export const thread = (n: number, bodies: string[]): Thread => ({
  id: `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  title: `スレッド${n}`,
  status: "done",
  posts: bodies.map((body_md, i) => ({ id: `p${n}-${i}`, res_no: i + 1, author_agent_id: "codex", body_md })),
});

export const pending = (n: number, slug: string, extra: Partial<Pending> = {}): Pending => ({
  id: `20000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  slug,
  title: `案${n}`,
  body_md: `案${n}の知識`,
  tags: [],
  source_refs: [{ type: "log", id: log(90 + n, "").id }],
  is_mine: true,
  ...extra,
});
