import {
  archiveAckInput,
  curationResultInput,
  curatorHeartbeatInput,
  getMemoryInput,
  LIMITS,
  listMemoriesInput,
  uncuratedThreadsInput,
  unprocessedLogsInput,
} from "@agent-chan/shared";
import { Hono } from "hono";
import { applyCuration, listUncuratedThreads } from "../db/curation.ts";
import { archiveLogs, CURATOR, listUnprocessedLogs, recordHeartbeat } from "../db/logs.ts";
import { getMemory, listMemories } from "../db/memories.ts";
import { listPendingProposals } from "../db/proposals.ts";
import type { TokenEnv } from "../middleware/token.ts";
import { parseInput, readBody, readQuery } from "./input.ts";

/** 編纂係のための窓口。Wikiを直接変える機能は置かず、更新案だけを受け取る。 */
export const internal = new Hono<TokenEnv>()
  .get("/unprocessed-logs", async (c) =>
    c.json(await listUnprocessedLogs(c.env.DB, readQuery(c, unprocessedLogsInput))),
  )
  .get("/uncurated-threads", async (c) =>
    c.json(await listUncuratedThreads(c.env.DB, readQuery(c, uncuratedThreadsInput), Date.now())),
  )
  .get("/memories", async (c) =>
    c.json(await listMemories(c.env.DB, readQuery(c, listMemoriesInput))),
  )
  // slugは「infra/d1」のように / を含む
  .get("/memories/:slug{.+}", async (c) => {
    const { slug } = parseInput(getMemoryInput, { slug: c.req.param("slug") });
    return c.json(await getMemory(c.env.DB, slug));
  })
  .get("/pending-proposals", async (c) => {
    const { agent_id } = c.get("principal");
    const pending = await listPendingProposals(c.env.DB, LIMITS.pendingProposals);
    return c.json({
      proposals: pending.flatMap((p) =>
        p.action === "delete"
          ? []
          : {
              id: p.id,
              slug: p.target_slug,
              title: p.proposed_title,
              body_md: p.proposed_body_md,
              tags: p.proposed_tags,
              source_refs: p.source_refs,
              // ほかのAIの案は、読めるが置き換えられない
              is_mine: p.created_by === agent_id,
            },
      ),
    });
  })
  .post("/curation-results", async (c) => {
    const input = await readBody(c, curationResultInput);
    return c.json(await applyCuration(c.env.DB, c.get("principal").agent_id, input, Date.now()));
  })
  .post("/heartbeat", async (c) => {
    const input = await readBody(c, curatorHeartbeatInput);
    await recordHeartbeat(c.env.DB, CURATOR, { ...input, platform: "other" }, Date.now());
    return c.json({ ok: true });
  })
  .post("/logs/archive-ack", async (c) => {
    const { log_ids } = await readBody(c, archiveAckInput);
    return c.json({ archived_count: await archiveLogs(c.env.DB, log_ids, Date.now()) });
  });
