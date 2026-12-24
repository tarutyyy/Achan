import type { getMemory } from "../db/memories.ts";
import type { Proposal } from "../db/proposals.ts";
import { diff } from "./diff.ts";
import { Form } from "./form.tsx";
import { Markdown, Page, Time, wikiPath } from "./layout.tsx";
import { SourceRefs } from "./wiki.tsx";

type Memory = Awaited<ReturnType<typeof getMemory>>;

const ACTION_NAMES = { create: "新しい記事", update: "記事の更新", delete: "記事の削除" } as const;
const STATUS_NAMES = { pending: "承認待ち", approved: "承認済み", rejected: "却下済み" } as const;
const SIGNS = { add: "+", del: "-", same: " ", skip: "…" } as const;

const Summary = ({ proposal }: { proposal: Proposal }) => (
  <p class="meta">
    <span class={proposal.action === "delete" ? "tag note" : "tag"}>{ACTION_NAMES[proposal.action]}</span>{" "}
    {proposal.target_slug} ・ {proposal.created_by} ・ <Time at={proposal.created_at} />
  </p>
);

export const ProposalListPage = (props: { proposals: Proposal[]; hasMore: boolean }) => (
  <Page title="承認" section="/proposals">
    <h1>承認待ちの提案</h1>
    <p class="lead">承認するまで、Wikiは変わりません。</p>
    {props.proposals.length === 0 ? (
      <p class="empty">承認待ちの提案はありません。</p>
    ) : (
      <ul class="rows">
        {props.proposals.map((proposal) => (
          <li>
            <a class="title" href={`/proposals/${proposal.id}`}>
              {proposal.proposed_title ?? proposal.target_slug}
            </a>
            <p>{proposal.rationale}</p>
            <Summary proposal={proposal} />
          </li>
        ))}
      </ul>
    )}
    {props.hasMore && <p class="meta">古い順に表示しています。処理すると、続きが出ます。</p>}
  </Page>
);

/** 見出しとタグの変更も見落とさないよう、本文と一緒に比べる。 */
const asText = (title: string, tags: string[], body: string) =>
  `題名: ${title}\nタグ: ${tags.join(", ")}\n\n${body}`;

export const ProposalPage = (props: { proposal: Proposal; memory: Memory | null; csrf: string }) => {
  const { proposal, memory, csrf } = props;
  const isPending = proposal.status === "pending";
  const isStale = (memory?.version ?? null) !== proposal.base_version;
  const before = memory ? asText(memory.title, memory.tags, memory.body_md) : "";
  const after =
    proposal.action === "delete"
      ? ""
      : asText(proposal.proposed_title ?? "", proposal.proposed_tags, proposal.proposed_body_md ?? "");
  return (
    <Page title="提案の確認" section="/proposals">
      <h1>{proposal.proposed_title ?? memory?.title ?? proposal.target_slug}</h1>
      <Summary proposal={proposal} />
      {memory && (
        <p class="meta">
          <a href={wikiPath(memory.slug)}>今の記事（第{memory.version}版）</a>
        </p>
      )}

      <h2>理由</h2>
      <Markdown source={proposal.rationale} />
      <h2>根拠</h2>
      <SourceRefs refs={proposal.source_refs} />

      {!isPending ? (
        <p class="alert">
          {STATUS_NAMES[proposal.status]}です。{proposal.review_note && `メモ: ${proposal.review_note}`}
        </p>
      ) : (
        <>
          {isStale && (
            <p class="alert">
              提案のあとで記事が変わったため、承認できません。却下すると、根拠の会話をもう一度編纂できます。
            </p>
          )}
          <h2>{isStale ? "今の記事との違い（参考）" : "変わるところ"}</h2>
          <pre class="diff">
            {diff(before, after).map((line) => (
              <span class={line.kind}>{`${SIGNS[line.kind]} ${line.text}\n`}</span>
            ))}
          </pre>
          {proposal.action !== "delete" && (
            <details>
              <summary>承認後の見え方</summary>
              <div class="post">
                <Markdown source={proposal.proposed_body_md ?? ""} />
              </div>
            </details>
          )}

          <h2>判断</h2>
          {!isStale && (
            <Form action={`/proposals/${proposal.id}/approve`} csrf={csrf}>
              <button class="main">{proposal.action === "delete" ? "承認して削除する" : "承認する"}</button>
            </Form>
          )}
          <Form action={`/proposals/${proposal.id}/reject`} csrf={csrf}>
            <label>
              却下の理由（任意）
              <br />
              <input name="note" maxlength={500} />
            </label>
            <label>
              <input type="checkbox" name="requeue" value="1" checked={isStale} />{" "}
              根拠をもう一度編纂する
            </label>
            <button>却下する</button>
          </Form>
        </>
      )}
    </Page>
  );
};
