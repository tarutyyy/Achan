import {
  type CreatePostInput,
  type CreateThreadInput,
  createPostInput,
  createThreadInput,
  type ListThreadsInput,
  listThreadsInput,
} from "@agent-chan/shared";
import { env } from "cloudflare:test";
import { createPost } from "../src/db/posts.ts";
import { createThread, listThreads } from "../src/db/threads.ts";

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
