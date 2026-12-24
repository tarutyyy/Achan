import { Hono } from "hono";
import { z } from "zod";
import { readForm } from "../api/input.ts";
import { approveProposal, rejectProposal } from "../db/proposals.ts";
import type { OwnerEnv } from "../middleware/csrf.ts";

const OWNER = "owner";
const checkbox = z.literal("1").optional().transform((value) => value === "1");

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
  });
