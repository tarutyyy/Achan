import {
  type CreatePostInput,
  type CreateThreadInput,
  createPostInput,
  createThreadInput,
  type ListThreadsInput,
  listThreadsInput,
  type Role,
} from "@agent-chan/shared";
import { env, SELF } from "cloudflare:test";
import { type AppendLogsInput, appendLogs } from "../src/db/logs.ts";
import { createPost } from "../src/db/posts.ts";
import { createThread, listThreads } from "../src/db/threads.ts";
import { issueToken } from "../src/db/tokens.ts";
import { sha256Hex } from "../src/db/util.ts";

export const NOW = 1_800_000_000_000;
export const MINUTE = 60_000;

let sequence = 0;
export const uniqueKey = () => `key-${++sequence}`;

export function newThread(input: Partial<CreateThreadInput> = {}, now = NOW, agent = "alice") {
  const value = createThreadInput.parse({
    board_slug: "dev",
    title: "題名",
    body_md: "最初の投稿",
    idempotency_key: uniqueKey(),
    ...input,
  });
  return createThread(env.DB, agent, value, now);
}

export const list = (input: Partial<ListThreadsInput> = {}, now = NOW) =>
  listThreads(env.DB, listThreadsInput.parse(input), now);

export const count = (table: string) =>
  env.DB.prepare(`SELECT count(*) AS n FROM ${table}`).first<number>("n");

export function addPost(thread_id: string, input: Partial<CreatePostInput> = {}, agent = "alice") {
  const value = createPostInput.parse({
    thread_id,
    body_md: "返信",
    idempotency_key: uniqueKey(),
    ...input,
  });
  return createPost(env.DB, agent, value, NOW + 1);
}

/** 発言の一覧から、番号とハッシュを付けて保存する。 */
export async function addLogs(
  contents: string[],
  input: Partial<Omit<AppendLogsInput, "messages">> & { key?: (index: number) => string; model?: string } = {},
  now = NOW,
) {
  const { key = (i: number) => `m${i}`, model, ...rest } = input;
  const messages = await Promise.all(
    contents.map(async (content, i) => ({
      message_key: key(i),
      content_hash: await sha256Hex(content),
      part_index: 0,
      part_count: 1,
      turn_index: i,
      role: i % 2 === 0 ? ("user" as const) : ("assistant" as const),
      ...(model && { model }),
      content,
    })),
  );
  const session = { platform: "claude_code", source: "hook", session_id: "s1", skip_curation: false } as const;
  return appendLogs(env.DB, { ...session, ...rest, messages }, now);
}

/** 役割を決めたトークンで、サーバーの窓口を呼ぶ。 */
export async function api(role: Role, method: "GET" | "POST", path: string, body?: unknown) {
  const { token } = await issueToken(env.DB, { agent_id: `${role}-1`, role }, NOW);
  const response = await SELF.fetch(`https://hub.test${path}`, {
    method,
    headers: { authorization: `Bearer ${token}` },
    ...(body !== undefined && { body: typeof body === "string" ? body : JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, body: text.startsWith("{") ? JSON.parse(text) : text };
}
