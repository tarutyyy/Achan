import type { Memory } from "./db/memories.ts";
import type { Proposal } from "./db/proposals.ts";
import { diff } from "./diff.ts";

/** 提案と、その対象になる今の記事。画面とチャットの承認で、同じ判定を使う。 */
export type Entry = { proposal: Proposal; memory: Memory | null };

export const SIGNS = { add: "+", del: "-", same: " ", skip: "…" } as const;

export const isStale = ({ proposal, memory }: Entry) => (memory?.version ?? null) !== proposal.base_version;
/** 記事の大部分が消える更新。編纂の誤りかもしれない。 */
export const isHalved = ({ proposal, memory }: Entry) =>
  proposal.action === "update" &&
  memory !== null &&
  (proposal.proposed_body_md ?? "").length <= memory.body_md.length / 2;

/** 一覧からまとめて承認せず、1件ずつ確かめてもらう理由。 */
export function reasonToOpen(entry: Entry): string | null {
  if (isStale(entry)) return "記事が変わったため承認できません";
  if (entry.proposal.action === "delete") return "記事の削除です";
  if (isHalved(entry)) return "本文が半分以下になります";
  return null;
}

/** 見出しとタグの変更も見落とさないよう、本文と一緒に比べる。 */
const asText = (title: string, tags: string[], body: string) =>
  `題名: ${title}\nタグ: ${tags.join(", ")}\n\n${body}`;

export function proposalChanges({ proposal, memory }: Entry) {
  const before = memory ? asText(memory.title, memory.tags, memory.body_md) : "";
  const after =
    proposal.action === "delete"
      ? ""
      : asText(proposal.proposed_title ?? "", proposal.proposed_tags, proposal.proposed_body_md ?? "");
  return diff(before, after);
}
