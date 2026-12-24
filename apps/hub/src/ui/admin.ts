import { exclusionInput, LIMITS } from "@agent-chan/shared";
import { Hono } from "hono";
import { z } from "zod";
import { readForm } from "../api/input.ts";
import { type Actor, closeThread, forceReleaseThread, reopenThread } from "../db/claims.ts";
import { deleteSession } from "../db/logs.ts";
import { approveProposal, rejectProposal } from "../db/proposals.ts";
import type { OwnerEnv } from "../middleware/csrf.ts";

const OWNER = "owner";
const checkbox = z.literal("1").optional().transform((value) => value === "1");

const actor: Actor = { kind: "owner", name: OWNER };
const closeForm = z.object({
  status: z.enum(["done", "closed"]),
  summary: z.string().trim().max(LIMITS.bodyLength).default(""),
});
const sessionForm = z.object(exclusionInput.shape);
const rejectForm = z.object({ note: z.string().trim().max(500).default(""), requeue: checkbox });

/** 画面からの変更の操作。終わったら画面に戻す。 */
export const admin = new Hono<OwnerEnv>()
  .post("/proposals/:id/approve", async (c) => {
    await approveProposal(c.env.DB, c.req.param("id"), OWNER, Date.now());
    return c.redirect("/proposals", 303);
  })
  .post("/proposals/:id/reject", async (c) => {
    const { note, requeue } = await readForm(c, rejectForm);
    const options = { requeue, ...(note && { note }) };
    await rejectProposal(c.env.DB, c.req.param("id"), OWNER, options, Date.now());
    return c.redirect("/proposals", 303);
  })
  .post("/threads/:id/release", async (c) => {
    const { id } = await forceReleaseThread(c.env.DB, c.req.param("id"), Date.now());
    return c.redirect(`/t/${id}`, 303);
  })
  .post("/threads/:id/close", async (c) => {
    const { status, summary } = await readForm(c, closeForm);
    const input = { thread_id: c.req.param("id"), status, ...(summary && { summary_md: summary }) };
    const { id } = await closeThread(c.env.DB, actor, input, Date.now());
    return c.redirect(`/t/${id}`, 303);
  })
  .post("/threads/:id/reopen", async (c) => {
    const { id } = await reopenThread(c.env.DB, c.req.param("id"), Date.now());
    return c.redirect(`/t/${id}`, 303);
  })
  .post("/logs/delete-session", async (c) => {
    await deleteSession(c.env.DB, await readForm(c, sessionForm), Date.now());
    return c.redirect("/logs", 303);
  });
