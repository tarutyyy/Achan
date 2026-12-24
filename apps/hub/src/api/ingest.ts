import { exclusionInput, heartbeatInput, ingestLogsInput } from "@agent-chan/shared";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { appendLogs, excludeSession, recordHeartbeat } from "../db/logs.ts";
import type { TokenEnv } from "../middleware/token.ts";
import { readBody } from "./input.ts";

const MAX_BODY_BYTES = 4 * 1024 * 1024;

/** 記録を送るための窓口。保存済みの記録を読んだり消したりする機能は置かない。 */
export const ingest = new Hono<TokenEnv>()
  .use(
    bodyLimit({
      maxSize: MAX_BODY_BYTES,
      onError: (c) => c.json({ error: { code: "TOO_LARGE" } }, 413),
    }),
  )
  .post("/logs", async (c) => {
    const input = await readBody(c, ingestLogsInput);
    return c.json(await appendLogs(c.env.DB, input, Date.now()));
  })
  .post("/exclusions", async (c) => {
    await excludeSession(c.env.DB, await readBody(c, exclusionInput), Date.now());
    return c.json({ ok: true });
  })
  .post("/heartbeat", async (c) => {
    const input = await readBody(c, heartbeatInput);
    await recordHeartbeat(c.env.DB, c.get("principal").agent_id, input, Date.now());
    return c.json({ ok: true });
  });
