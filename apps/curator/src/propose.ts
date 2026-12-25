import { LIMITS, type ProposalInput, proposalInput, redact, type SourceRef } from "@agent-chan/shared";
import { z } from "zod";
import { ask, COMMON_RULES } from "./ask.ts";
import type { Runner } from "./claude.ts";
import { type Article, CuratorError, type Pending } from "./hub.ts";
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
- 「承認待ちの案」がある記事は、今の内容にその案の知識も合わせて、1つの全文にする。あなたの答えが承認待ちの案に置き換わるので、案にしかない「残すもの」を落とさない。
- 承認待ちの案は、利用者がまだ確認していない下書き。「残さないもの」は引き継がずに省き、書き方も短く整え直す。
- 承認待ちの案どうしや<材料>と食い違うときは、新しいほうに直す。案は古い順に並んでいる。
- rationaleには、承認待ちの案との違いではなく、今の内容から何が変わるかを書く。
- 新しい事実が今の内容と食い違うときは、新しいほうに直し、rationaleに書く。
- <材料>から確かに言えることだけを書く。AIの推測にすぎないことは書かないか、「未確認」と明記する。
- 残すもの: 決まったことと理由、今の仕組みと使い方、問題の原因と直し方、利用者の好みや方針、まだ決まっていないこと。
- 残さないもの: テストの件数や合否、commit・push・公開・レビュー待ちなどの進み具合、実行にかかった時間や件数、試してやめた案の細かな経過、いつ何をしたかの報告。やめた案は、同じ失敗を防げるときだけ理由を1行で書く。
- 数か月後に読んでも正しい書き方にする。「次は」「まだ」「今日」のような、すぐ古くなる書き方を避ける。
- 同じ決定や事実を複数の記事に書かない。一番合う記事に書き、ほかの記事からはリンクする。記事どうしで食い違わせない。
- ほかの記事へのリンクは [[slug]] とだけ書く。例: [[infra/d1-limits]]。リンクしてよいのは、<書く記事>か、今の内容や承認待ちの案ですでにリンクしている記事だけ。
- 誰の発言や判断かを書くときは「AI」とだけ書かず、<材料>のbyにある名前とモデル名で書く。
- あとから読む人とAIのために、短い見出しと箇条書きで、結論から書く。日本語で書く。
- refsには、根拠にした材料のrefだけを書く。
- 書くことがなかった記事は、答えに含めない。`;

/**
 * 記事の更新案を作る。版と根拠のIDは、推論に任せずこちらで入れる。
 * replacedは、新しい案に含めたので取り下げる、自分の承認待ちの案のID。
 */
export async function propose(
  runner: Runner,
  targets: Target[],
  articles: Map<string, Article>,
  pending: Pending[],
  material: Material,
): Promise<{ proposals: ProposalInput[]; replaced: string[] }> {
  const waiting = Map.groupBy(pending, (p) => p.slug);
  const list = targets.map(({ slug, reason }) => {
    const article = articles.get(slug);
    const now = article && { title: article.title, tags: article.tags, body_md: article.body_md };
    const drafts = waiting.get(slug)?.map(({ title, tags, body_md }) => ({ title, tags, body_md }));
    return JSON.stringify({
      slug,
      書く理由: reason,
      今の内容: now ?? "なし（新しい記事）",
      ...(drafts && { 承認待ちの案: drafts }),
    });
  });
  const input = `<書く記事>\n${list.join("\n")}\n</書く記事>\n\n<材料>\n${material.text}\n</材料>`;

  return ask(runner, { system: SYSTEM, input, schema: answer }, ({ proposals }) => {
    const seen = new Set<string>();
    const replaced: string[] = [];
    const accepted = proposals.flatMap((draft): ProposalInput[] => {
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
      const isSame = (old: { title: string; body_md: string }) =>
        old.title === content.title && old.body_md.trim() === content.body_md.trim();
      if (article && isSame(article)) return [];
      const drafts = waiting.get(slug) ?? [];
      if (drafts.length === 1 && isSame(drafts[0]!)) return [];
      const mine = drafts.filter((p) => p.is_mine);
      const parsed = proposalInput.safeParse({
        ...(article ? { action: "update", base_version: article.version } : { action: "create" }),
        target_slug: slug,
        ...content,
        rationale: redact(draft.rationale),
        // 却下で材料を戻すときのために、置き換える案の根拠も引き継ぐ
        source_refs: uniqueRefs([...sources, ...mine.flatMap((p) => p.source_refs)]),
      });
      if (!parsed.success) throw new CuratorError("BAD_ANSWER", `${slug}: ${z.prettifyError(parsed.error)}`);
      replaced.push(...mine.map((p) => p.id));
      return [parsed.data];
    });
    return { proposals: accepted, replaced };
  });
}

const uniqueRefs = (refs: SourceRef[]) =>
  [...new Map(refs.map((ref) => [`${ref.type}:${ref.id}`, ref])).values()].slice(0, LIMITS.sourceRefs);
