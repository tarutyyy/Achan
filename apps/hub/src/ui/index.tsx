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
import { findMemories, getMemory, listMemories, searchMemories } from "../db/memories.ts";
import {
  countPendingProposals,
  getProposal,
  listPendingProposals,
  listRevisions,
  nextPendingId,
} from "../db/proposals.ts";
import { getThread, listThreads } from "../db/threads.ts";
import { HubError } from "../errors.ts";
import { csrf, type OwnerEnv } from "../middleware/csrf.ts";
import { admin } from "./admin.ts";
import { BoardPage, HomePage, ThreadPage } from "./board.tsx";
import { describe, errorPage } from "./error.tsx";
import { sessionPath } from "./layout.tsx";
import { LogDeletePage, LogListPage, LogSessionPage } from "./logs.tsx";
import { ProposalListPage, ProposalPage } from "./proposals.tsx";
import { STYLE } from "./style.ts";
import { WikiListPage, WikiPage } from "./wiki.tsx";

export const ui = new Hono<OwnerEnv>();

/** 入力の誤りだけを文章にして返し、画面はそのまま表示する。 */
async function orMessage<T>(run: () => Promise<T>): Promise<{ value?: T; error?: string }> {
  try {
    return { value: await run() };
  } catch (error) {
    if (error instanceof HubError) return { error: describe(error) };
    throw error;
  }
}

const findMemory = (db: D1Database, slug: string) =>
  getMemory(db, slug).catch((error: unknown) => {
    if (error instanceof HubError && error.code === "NOT_FOUND") return null;
    throw error;
  });

ui.use(async (c, next) => {
  await next();
  c.header("Cache-Control", "no-store");
});
ui.onError(errorPage);

ui.get("/style.css", (c) => c.body(STYLE, 200, { "Content-Type": "text/css; charset=utf-8" }));

ui.use(csrf);
ui.route("/api/admin", admin);

ui.get("/", async (c) => {
  const now = Date.now();
  const [boards, { threads }, ingest, pending] = await Promise.all([
    listBoards(c.env.DB),
    listThreads(c.env.DB, listThreadsInput.parse({}), now),
    listIngestStatus(c.env.DB, now),
    countPendingProposals(c.env.DB),
  ]);
  return c.html(
    <HomePage boards={boards} threads={threads} ingest={ingest} pending={pending} />,
  );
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
  return c.html(<ThreadPage thread={thread} posts={posts} csrf={c.get("csrf")} />);
});

ui.get("/wiki", async (c) => {
  const query = c.req.query("q")?.trim() ?? "";
  if (query) {
    const { value, error } = await orMessage(() =>
      searchMemories(c.env.DB, parseInput(searchMemoriesInput, { query, limit: LIMITS.memorySearch.max })),
    );
    return c.html(<WikiListPage
        entries={value?.memories ?? []}
        query={query}
        error={error}
        isPartial={value?.partial_match}
        next={null}
      />);
  }
  const input = parseInput(listMemoriesInput, { cursor: c.req.query("cursor") });
  const { memories, next_cursor } = await listMemories(c.env.DB, input);
  return c.html(<WikiListPage entries={memories} query="" next={next_cursor} />);
});

ui.get("/wiki/:slug{.+}", async (c) => {
  const { slug } = parseInput(getMemoryInput, { slug: c.req.param("slug") });
  const [memory, revisions] = await Promise.all([
    findMemory(c.env.DB, slug),
    listRevisions(c.env.DB, slug),
  ]);
  if (!memory && revisions.length === 0) throw new HubError("NOT_FOUND");
  return c.html(<WikiPage slug={slug} memory={memory} revisions={revisions} />);
});

const resultCount = z.coerce.number().int().min(0).max(LIMITS.proposalList).optional().catch(undefined);
const bulkResultQuery = z.object({ approved: resultCount, failed: resultCount });
ui.get("/proposals", async (c) => {
  const limit = LIMITS.proposalList;
  const proposals = await listPendingProposals(c.env.DB, limit + 1);
  const shown = proposals.slice(0, limit);
  const memories = await findMemories(c.env.DB, shown.map((p) => p.target_slug));
  const { approved, failed } = parseInput(bulkResultQuery, c.req.query());
  return c.html(
    <ProposalListPage
      entries={shown.map((proposal) => ({ proposal, memory: memories.get(proposal.target_slug) ?? null }))}
      hasMore={proposals.length > limit}
      result={approved === undefined ? null : { approved, failed: failed ?? 0 }}
      csrf={c.get("csrf")}
    />,
  );
});

ui.get("/proposals/:id", async (c) => {
  const proposal = await getProposal(c.env.DB, c.req.param("id"));
  const [memory, pending, next] = await Promise.all([
    findMemory(c.env.DB, proposal.target_slug),
    countPendingProposals(c.env.DB),
    nextPendingId(c.env.DB, proposal),
  ]);
  const done = z.enum(["approved", "rejected"]).optional().catch(undefined).parse(c.req.query("done"));
  const props = { proposal, memory, pending, next, done, csrf: c.get("csrf") };
  return c.html(<ProposalPage {...props} />);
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
  const ingest = await listIngestStatus(c.env.DB, Date.now());
  const props = { query, platform, hits: null, sessions, ingest, next: nextQuery("before", next) };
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

ui.get("/logs/:platform/:session/delete", async (c) => {
  const { platform, session: session_id } = c.req.param();
  const input = parseInput(getLogSessionInput, { platform, session_id, limit: 1 });
  const { session_title } = await getLogSession(c.env.DB, input);
  const props = { platform: input.platform, sessionId: session_id, title: session_title };
  return c.html(<LogDeletePage {...props} csrf={c.get("csrf")} />);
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
