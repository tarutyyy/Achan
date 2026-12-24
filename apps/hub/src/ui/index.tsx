import {
  getLogSessionInput,
  getMemoryInput,
  getThreadInput,
  LIMITS,
  listMemoriesInput,
  listThreadsInput,
  PLATFORMS,
  searchLogsInput,
  searchMemoriesInput,
} from "@agent-chan/shared";
import { Hono } from "hono";
import { z } from "zod";
import { parseInput } from "../api/input.ts";
import { listBoards } from "../db/boards.ts";
import { getLogSession, listIngestStatus, listLogSessions, searchLogs } from "../db/logs.ts";
import { getMemory, listMemories, searchMemories } from "../db/memories.ts";
import { listRevisions } from "../db/proposals.ts";
import { getThread, listThreads } from "../db/threads.ts";
import { HubError, httpStatus } from "../errors.ts";
import { BoardPage, HomePage, ThreadPage } from "./board.tsx";
import { Page, sessionPath } from "./layout.tsx";
import { LogListPage, LogSessionPage } from "./logs.tsx";
import { STYLE } from "./style.ts";
import { WikiListPage, WikiPage } from "./wiki.tsx";

export const ui = new Hono<{ Bindings: Cloudflare.Env }>();

const MESSAGES: Partial<Record<string, string>> = {
  NOT_FOUND: "見つかりませんでした。",
  INVALID_INPUT: "入力の形が正しくありません。",
  INVALID_CURSOR: "ページの場所が正しくありません。",
};
const describe = (error: HubError) => MESSAGES[error.code] ?? error.message;

/** 入力の誤りだけを文章にして返し、画面はそのまま表示する。 */
async function orMessage<T>(run: () => Promise<T>): Promise<{ value?: T; error?: string }> {
  try {
    return { value: await run() };
  } catch (error) {
    if (error instanceof HubError) return { error: describe(error) };
    throw error;
  }
}

ui.use(async (c, next) => {
  await next();
  c.header("Cache-Control", "no-store");
});
ui.onError((error, c) => {
  const known = error instanceof HubError;
  if (!known) console.error(error);
  return c.html(
    <Page title="エラー">
      <h1>{known ? describe(error) : "問題が起きました。"}</h1>
      <p>
        <a href="/">掲示板に戻る</a>
      </p>
    </Page>,
    known ? httpStatus(error) : 500,
  );
});

ui.get("/style.css", (c) => c.body(STYLE, 200, { "Content-Type": "text/css; charset=utf-8" }));

ui.get("/", async (c) => {
  const now = Date.now();
  const [boards, { threads }, ingest] = await Promise.all([
    listBoards(c.env.DB),
    listThreads(c.env.DB, listThreadsInput.parse({}), now),
    listIngestStatus(c.env.DB),
  ]);
  return c.html(<HomePage boards={boards} threads={threads} ingest={ingest} now={now} />);
});

ui.get("/b/:slug", async (c) => {
  const input = parseInput(listThreadsInput, {
    board_slug: c.req.param("slug"),
    cursor: c.req.query("cursor"),
    limit: LIMITS.threadList.max,
  });
  const board = (await listBoards(c.env.DB)).find((b) => b.slug === input.board_slug);
  if (!board) throw new HubError("NOT_FOUND");
  const { threads, next_cursor } = await listThreads(c.env.DB, input, Date.now());
  return c.html(<BoardPage board={board} threads={threads} next={next_cursor} />);
});

ui.get("/t/:id", async (c) => {
  const input = parseInput(getThreadInput, { thread_id: c.req.param("id") });
  // 上限の50件に、完了メモの1件を足した数まで1画面に出す
  const all = { ...input, limit: LIMITS.postsPerThread + 1 };
  const { thread, posts } = await getThread(c.env.DB, all, Date.now());
  return c.html(<ThreadPage thread={thread} posts={posts} />);
});

ui.get("/wiki", async (c) => {
  const query = c.req.query("q")?.trim() ?? "";
  if (query) {
    const { value = [], error } = await orMessage(() =>
      searchMemories(c.env.DB, parseInput(searchMemoriesInput, { query, limit: LIMITS.memorySearch.max })),
    );
    return c.html(<WikiListPage entries={value} query={query} error={error} next={null} />);
  }
  const input = parseInput(listMemoriesInput, { cursor: c.req.query("cursor") });
  const { memories, next_cursor } = await listMemories(c.env.DB, input);
  return c.html(<WikiListPage entries={memories} query="" next={next_cursor} />);
});

ui.get("/wiki/:slug{.+}", async (c) => {
  const { slug } = parseInput(getMemoryInput, { slug: c.req.param("slug") });
  const [memory, revisions] = await Promise.all([
    getMemory(c.env.DB, slug).catch((error: unknown) => {
      if (error instanceof HubError) return null;
      throw error;
    }),
    listRevisions(c.env.DB, slug),
  ]);
  if (!memory && revisions.length === 0) throw new HubError("NOT_FOUND");
  return c.html(<WikiPage slug={slug} memory={memory} revisions={revisions} />);
});

const logListQuery = z.object({
  q: z.string().trim().default(""),
  platform: z.enum(PLATFORMS).optional().catch(undefined),
  cursor: z.string().optional(),
  before: z.coerce.number().int().positive().optional().catch(undefined),
});
ui.get("/logs", async (c) => {
  const { q: query, platform, cursor, before } = parseInput(logListQuery, c.req.query());
  const nextQuery = (name: string, value: string | number | null) =>
    value === null
      ? null
      : new URLSearchParams({ q: query, platform: platform ?? "", [name]: String(value) }).toString();
  if (query) {
    const { value, error } = await orMessage(() =>
      searchLogs(c.env.DB, parseInput(searchLogsInput, { query, platform, cursor, limit: LIMITS.logSearch.max })),
    );
    const next = nextQuery("cursor", value?.next_cursor ?? null);
    const props = { query, platform, error, hits: value?.logs ?? [], sessions: [], next };
    return c.html(<LogListPage {...props} />);
  }
  const { sessions, next } = await listLogSessions(c.env.DB, { platform, before, limit: 30 });
  const props = { query, platform, hits: null, sessions, next: nextQuery("before", next) };
  return c.html(<LogListPage {...props} />);
});

ui.get("/logs/:platform/:session", async (c) => {
  const input = parseInput(getLogSessionInput, {
    platform: c.req.param("platform"),
    session_id: c.req.param("session"),
    from_turn: Number(c.req.query("from_turn") ?? 0),
    cursor: c.req.query("cursor"),
    limit: LIMITS.logSession.max,
  });
  return c.html(<LogSessionPage session={await getLogSession(c.env.DB, input)} />);
});

/** 根拠のIDから、元の画面へ移る。 */
ui.get("/ref/:type/:id", async (c) => {
  const { type, id } = c.req.param();
  if (type === "thread") return c.redirect(`/t/${encodeURIComponent(id)}`);
  if (type === "post") {
    const post = await c.env.DB.prepare("SELECT thread_id, res_no FROM posts WHERE id = ?1")
      .bind(id)
      .first<{ thread_id: string; res_no: number }>();
    if (post) return c.redirect(`/t/${post.thread_id}#r${post.res_no}`);
  }
  if (type === "log") {
    const log = await c.env.DB.prepare(
      "SELECT platform, session_id, turn_index FROM interaction_logs WHERE id = ?1",
    )
      .bind(id)
      .first<{ platform: string; session_id: string; turn_index: number }>();
    if (log) return c.redirect(`${sessionPath(log.platform, log.session_id)}?from_turn=${log.turn_index}`);
  }
  throw new HubError("NOT_FOUND");
});

ui.get("*", () => {
  throw new HubError("NOT_FOUND");
});
