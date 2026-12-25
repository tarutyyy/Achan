import { exclusionInput, LIMITS, proposalEditInput } from "@agent-chan/shared";
import { Hono } from "hono";
import { z } from "zod";
import { parseInput, readForm } from "../api/input.ts";
import { type Actor, closeThread, forceReleaseThread, reopenThread } from "../db/claims.ts";
import { deleteSession } from "../db/logs.ts";
import {
  approveProposal,
  approveProposals,
  getProposal,
  nextPendingId,
  type Proposal,
  rejectProposal,
} from "../db/proposals.ts";
import { HubError, httpStatus } from "../errors.ts";
import type { OwnerEnv } from "../middleware/csrf.ts";
import { ProposalEditFailedPage } from "./proposals.tsx";

const OWNER = "owner";
const checkbox = z.literal("1").optional().transform((value) => value === "1");

const actor: Actor = { kind: "owner", name: OWNER };
const closeForm = z.object({
  status: z.enum(["done", "closed"]),
  summary: z.string().trim().max(LIMITS.bodyLength).default(""),
});
const sessionForm = z.object(exclusionInput.shape);
const bulkForm = z.object({ "ids[]": z.array(z.uuid()).max(LIMITS.proposalList).default([]) });
const editForm = z.object({ title: z.string(), tags: z.string(), body_md: z.string() });
const rejectForm = z.object({ note: z.string().trim().max(500).default(""), requeue: checkbox });

/** 続けて審査できるよう、次の提案を開く。残っていなければ一覧に戻る。 */
async function nextPath(db: D1Database, reviewed: Proposal) {
  const next = await nextPendingId(db, reviewed);
  return next ? `/proposals/${next}?done=${reviewed.status}` : "/proposals";
}

/** 画面からの変更の操作。終わったら画面に戻す。 */
export const admin = new Hono<OwnerEnv>()
  .post("/proposals/:id/approve", async (c) => {
    const approved = await approveProposal(c.env.DB, c.req.param("id"), OWNER, Date.now());
    return c.redirect(await nextPath(c.env.DB, approved), 303);
  })
  .post("/proposals/approve", async (c) => {
    const { "ids[]": ids } = await readForm(c, bulkForm);
    const selected = new Set(ids);
    const approved = await approveProposals(c.env.DB, [...selected], OWNER, Date.now());
    const failed = selected.size - approved.length;
    return c.redirect(`/proposals?approved=${approved.length}&failed=${failed}`, 303);
  })
  .post("/proposals/:id/approve-edited", async (c) => {
    const id = c.req.param("id");
    const form = await readForm(c, editForm);
    // ブラウザは、フォームの改行をCRLFにして送る
    const body_md = form.body_md.replaceAll("\r\n", "\n");
    try {
      const edit = parseInput(proposalEditInput, {
        title: form.title.trim(),
        tags: [...new Set(form.tags.split(/[,、]/).map((tag) => tag.trim()).filter(Boolean))],
        body_md,
      });
      const proposal = await getProposal(c.env.DB, id);
      if (proposal.action === "delete") throw new HubError("INVALID_INPUT");
      const isSame =
        edit.title === proposal.proposed_title &&
        edit.body_md === proposal.proposed_body_md?.replaceAll("\r\n", "\n") &&
        JSON.stringify(edit.tags) === JSON.stringify(proposal.proposed_tags);
      const approved = await approveProposal(c.env.DB, id, OWNER, Date.now(), isSame ? undefined : edit);
      return c.redirect(await nextPath(c.env.DB, approved), 303);
    } catch (error) {
      if (!(error instanceof HubError)) throw error;
      return c.html(ProposalEditFailedPage({ id, error, ...form, body_md }), httpStatus(error));
    }
  })
  .post("/proposals/:id/reject", async (c) => {
    const { note, requeue } = await readForm(c, rejectForm);
    const options = { requeue, ...(note && { note }) };
    const rejected = await rejectProposal(c.env.DB, c.req.param("id"), OWNER, options, Date.now());
    return c.redirect(await nextPath(c.env.DB, rejected), 303);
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
