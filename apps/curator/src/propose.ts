import { type ProposalInput, proposalInput, redact } from "@agent-chan/shared";
import { z } from "zod";
import { ask, COMMON_RULES } from "./ask.ts";
import type { Runner } from "./claude.ts";
import { type Article, CuratorError } from "./hub.ts";
import type { Material } from "./material.ts";
import type { Target } from "./select.ts";

const answer = z.object({
  proposals: z.array(
    z.object({
      slug: z.string(),
      title: z.string(),
      body_md: z.string().describe("記事の全文（Markdown）"),
      tags: z.array(z.string()),
      rationale: z.string().describe("何を、なぜ変えるか。1〜3文"),
      refs: z.array(z.string()).describe("根拠にした材料のref。例: L3, T1"),
    }),
  ),
});

const SYSTEM = `${COMMON_RULES}

<書く記事>のそれぞれについて、<材料>の知識を加えた記事の全文を書いてください。内容は利用者が確認してから反映されます。

- 「今の内容」がある記事は、変える必要のない部分を一字一句そのまま残す。省略や要約をしない。
- 新しい事実が今の内容と食い違うときは、新しいほうに直し、rationaleに書く。
- <材料>から確かに言えることだけを書く。AIの推測にすぎないことは書かないか、「未確認」と明記する。
- 誰の発言や判断かを書くときは「AI」とだけ書かず、<材料>のbyにある名前とモデル名で書く。
- あとから読む人とAIのために、短い見出しと箇条書きで、結論から書く。日本語で書く。
- refsには、根拠にした材料のrefだけを書く。
- 書くことがなかった記事は、答えに含めない。`;

/** 記事の更新案を作る。版と根拠のIDは、推論に任せずこちらで入れる。 */
export async function propose(
  runner: Runner,
  targets: Target[],
  articles: Map<string, Article>,
  material: Material,
): Promise<ProposalInput[]> {
  const list = targets.map(({ slug, reason }) => {
    const article = articles.get(slug);
    const now = article && { title: article.title, tags: article.tags, body_md: article.body_md };
    return JSON.stringify({ slug, 書く理由: reason, 今の内容: now ?? "なし（新しい記事）" });
  });
  const input = `<書く記事>\n${list.join("\n")}\n</書く記事>\n\n<材料>\n${material.text}\n</材料>`;

  return ask(runner, { system: SYSTEM, input, schema: answer }, ({ proposals }) => {
    const seen = new Set<string>();
    return proposals.flatMap((draft): ProposalInput[] => {
      const { slug, refs } = draft;
      if (!targets.some((target) => target.slug === slug) || seen.has(slug)) {
        throw new CuratorError("BAD_ANSWER", `<書く記事>にないか、重複したslugです: ${slug}`);
      }
      seen.add(slug);
      const sources = [...new Set(refs)].map((ref) => {
        const source = material.refs.get(ref);
        if (!source) throw new CuratorError("BAD_ANSWER", `<材料>にないrefです: ${ref}`);
        return source;
      });
      const article = articles.get(slug);
      const content = { title: redact(draft.title).trim(), body_md: redact(draft.body_md), tags: draft.tags };
      if (article && article.title === content.title && article.body_md.trim() === content.body_md.trim()) {
        return [];
      }
      const parsed = proposalInput.safeParse({
        ...(article ? { action: "update", base_version: article.version } : { action: "create" }),
        target_slug: slug,
        ...content,
        rationale: redact(draft.rationale),
        source_refs: sources,
      });
      if (!parsed.success) throw new CuratorError("BAD_ANSWER", `${slug}: ${z.prettifyError(parsed.error)}`);
      return [parsed.data];
    });
  });
}
