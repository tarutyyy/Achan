import { memorySlug } from "@agent-chan/shared";
import { z } from "zod";
import { ask, COMMON_RULES } from "./ask.ts";
import type { Runner } from "./claude.ts";
import type { Heading, Pending } from "./hub.ts";
import type { Material } from "./material.ts";

const MAX_TARGETS = 5;
const answer = z.object({
  targets: z
    .array(z.object({ slug: z.string(), reason: z.string() }))
    .describe(`最大${MAX_TARGETS}件。残す知識がなければ空にする`),
});

export type Target = { slug: string; reason: string; version: number | null };

const SYSTEM = `${COMMON_RULES}

<材料>から、これからの作業でも役に立つ知識を探し、それを書くべき記事を選んでください。

残すもの: 決まったことと理由、調べて分かった事実、問題の原因と直し方、環境や道具の使い方、利用者の好みや方針。
残さないもの: 途中の試行錯誤、その場限りの作業の報告、雑談、一般に知られていること、確かめていない推測。

- <記事の一覧>に合う記事があれば、そのslugをそのまま使う。似た記事を新しく作らない。
- 「承認待ち」の記事も、すでにある記事と同じように扱う。
- 同じ対象（同じサイトやアプリなど）の記事がすでにあれば、新しいslugの分野の部分をそれに揃える。
- なければ新しいslugを付ける。形式は「分野/話題」で、英小文字・数字・ハイフンだけを使う。例: infra/d1-limits
- 残すべき知識がなければ、targetsを空にする。無理に作らない。`;

export async function selectTargets(
  runner: Runner,
  headings: Heading[],
  pending: Pending[],
  material: Material,
): Promise<Target[]> {
  const versions = new Map(headings.map((heading) => [heading.slug, heading.version]));
  const waiting = new Map(pending.map((p) => [p.slug, p]));
  const list = [
    ...headings.map(({ slug, title, tags }) =>
      JSON.stringify({ slug, title, tags, ...(waiting.has(slug) && { 状態: "更新の案が承認待ち" }) }),
    ),
    ...[...waiting.values()]
      .filter(({ slug }) => !versions.has(slug))
      .map(({ slug, title, tags }) => JSON.stringify({ slug, title, tags, 状態: "新しい記事の案が承認待ち" })),
  ].join("\n");
  const input = `<記事の一覧>\n${list || "（まだ記事はない）"}\n</記事の一覧>\n\n<材料>\n${material.text}\n</材料>`;

  return ask(runner, { system: SYSTEM, input, schema: answer }, ({ targets }) => {
    const unique = new Map(targets.map((target) => [target.slug, target]));
    return [...unique.values()]
      .filter(({ slug }) => versions.has(slug) || memorySlug.safeParse(slug).success)
      .slice(0, MAX_TARGETS)
      .map(({ slug, reason }) => ({ slug, reason, version: versions.get(slug) ?? null }));
  });
}
