import { LIMITS } from "@agent-chan/shared";
import type { Memory } from "../db/memories.ts";
import type { Proposal } from "../db/proposals.ts";
import type { HubError } from "../errors.ts";
import { diff } from "./diff.ts";
import { describe } from "./error.tsx";
import { Form } from "./form.tsx";
import { Markdown, Page, Time, wikiPath } from "./layout.tsx";
import { SourceRefs } from "./wiki.tsx";

type Entry = { proposal: Proposal; memory: Memory | null };

const ACTION_NAMES = { create: "新しい記事", update: "記事の更新", delete: "記事の削除" } as const;
const STATUS_NAMES = { pending: "承認待ち", approved: "承認済み", rejected: "却下済み" } as const;
const SIGNS = { add: "+", del: "-", same: " ", skip: "…" } as const;

const Summary = ({ proposal }: { proposal: Proposal }) => (
  <p class="meta">
    <span class={proposal.action === "delete" ? "tag note" : "tag"}>{ACTION_NAMES[proposal.action]}</span>{" "}
    {proposal.target_slug} ・ {proposal.created_by} ・ <Time at={proposal.created_at} />
  </p>
);

const isStale = ({ proposal, memory }: Entry) => (memory?.version ?? null) !== proposal.base_version;
/** 記事の大部分が消える更新。編纂の誤りかもしれない。 */
const isHalved = ({ proposal, memory }: Entry) =>
  proposal.action === "update" &&
  memory !== null &&
  (proposal.proposed_body_md ?? "").length <= memory.body_md.length / 2;

/** 一覧からまとめて承認せず、1件ずつ確かめてもらう理由。 */
function reasonToOpen(entry: Entry): string | null {
  if (isStale(entry)) return "記事が変わったため承認できません";
  if (entry.proposal.action === "delete") return "記事の削除です";
  if (isHalved(entry)) return "本文が半分以下になります";
  return null;
}

/** 見出しとタグの変更も見落とさないよう、本文と一緒に比べる。 */
const asText = (title: string, tags: string[], body: string) =>
  `題名: ${title}\nタグ: ${tags.join(", ")}\n\n${body}`;

const Changes = ({ proposal, memory }: Entry) => {
  const before = memory ? asText(memory.title, memory.tags, memory.body_md) : "";
  const after =
    proposal.action === "delete"
      ? ""
      : asText(proposal.proposed_title ?? "", proposal.proposed_tags, proposal.proposed_body_md ?? "");
  return (
    <pre class="diff">
      {diff(before, after).map((line) => (
        <span class={line.kind}>{`${SIGNS[line.kind]} ${line.text}\n`}</span>
      ))}
    </pre>
  );
};

const ProposalRow = ({ entry }: { entry: Entry }) => {
  const { proposal } = entry;
  const reason = reasonToOpen(entry);
  const title = proposal.proposed_title ?? proposal.target_slug;
  return (
    <li>
      {reason ? (
        <span class="tag note">{reason}</span>
      ) : (
        <label>
          <input type="checkbox" name="ids[]" value={proposal.id} aria-label={`「${title}」を選ぶ`} /> 選ぶ
        </label>
      )}{" "}
      <a class="title" href={`/proposals/${proposal.id}`}>
        {title}
      </a>
      <p>{proposal.rationale}</p>
      <Summary proposal={proposal} />
      <details>
        <summary>{proposal.action === "create" ? "内容を読む" : "変わるところを見る"}</summary>
        {proposal.action === "create" ? (
          <div class="post">
            <Markdown source={proposal.proposed_body_md ?? ""} />
          </div>
        ) : (
          <Changes {...entry} />
        )}
      </details>
    </li>
  );
};

export const ProposalListPage = (props: {
  entries: Entry[];
  hasMore: boolean;
  result: { approved: number; failed: number } | null;
  csrf: string;
}) => (
  <Page title="承認" section="/proposals">
    <h1>承認待ちの提案</h1>
    <p class="lead">承認するまで、Wikiは変わりません。直してから承認するときは、題名を開いてください。</p>
    {props.result && (
      <p class="alert" role="status">
        {props.result.approved}件を承認しました。
        {props.result.failed > 0 &&
          `${props.result.failed}件は、同じ記事への提案が重なっているか、すでに状況が変わったため、承認していません。`}
      </p>
    )}
    {props.entries.length === 0 ? (
      <p class="empty">承認待ちの提案はありません。</p>
    ) : (
      <Form action="/proposals/approve" csrf={props.csrf} class="bulk">
        <ul class="rows">
          {props.entries.map((entry) => (
            <ProposalRow entry={entry} />
          ))}
        </ul>
        <button class="main">選んだ提案を承認する</button>
      </Form>
    )}
    {props.hasMore && <p class="meta">古い順に表示しています。処理すると、続きが出ます。</p>}
  </Page>
);

const EditFields = (props: { title: string; tags: string; body_md: string }) => (
  <>
    <label class="wide">
      題名
      <br />
      <input name="title" value={props.title} maxlength={LIMITS.titleLength} required />
    </label>
    <label class="wide">
      タグ（「,」で区切る）
      <br />
      <input name="tags" value={props.tags} />
    </label>
    <label class="wide">
      本文（Markdown）
      <br />
      {/* 先頭の改行は、ブラウザが1つ読み飛ばす */}
      <textarea name="body_md" rows={20} maxlength={LIMITS.wikiBodyLength} required>
        {`\n${props.body_md}`}
      </textarea>
    </label>
  </>
);

/** 直した文章が失われないよう、承認できなかった理由と一緒に見せる。 */
export const ProposalEditFailedPage = (props: {
  id: string;
  error: HubError;
  title: string;
  tags: string;
  body_md: string;
}) => (
  <Page title="承認できませんでした" section="/proposals">
    <h1>承認できませんでした</h1>
    <p class="alert">{describe(props.error)}</p>
    <p>
      直した内容は、まだ保存されていません。必要なら写してから、
      <a href={`/proposals/${encodeURIComponent(props.id)}`}>提案を開き直してください</a>。
    </p>
    <EditFields title={props.title} tags={props.tags} body_md={props.body_md} />
  </Page>
);

export const ProposalPage = (props: {
  proposal: Proposal;
  memory: Memory | null;
  pending: number;
  next: string | null;
  done?: "approved" | "rejected" | undefined;
  csrf: string;
}) => {
  const { proposal, memory, csrf } = props;
  const isPending = proposal.status === "pending";
  const stale = isStale(props);
  return (
    <Page title="提案の確認" section="/proposals">
      {props.done && (
        <p class="alert" role="status">
          前の提案を{props.done === "approved" ? "承認" : "却下"}しました。
        </p>
      )}
      <p class="meta">
        <a href="/proposals">一覧</a> ・ 承認待ち {props.pending}件
        {props.next && (
          <>
            {" ・ "}
            <a href={`/proposals/${props.next}`}>{isPending ? "あとで決めて次へ" : "次の提案へ"}</a>
          </>
        )}
      </p>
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
          {stale && (
            <p class="alert">
              提案のあとで記事が変わったため、承認できません。却下すると、根拠の会話をもう一度編纂できます。
            </p>
          )}
          {!stale && isHalved(props) && (
            <p class="alert">本文が元の半分以下になります。必要な内容が消えていないか確かめてください。</p>
          )}
          <h2>{stale ? "今の記事との違い（参考）" : "変わるところ"}</h2>
          <Changes proposal={proposal} memory={memory} />
          {proposal.action !== "delete" && (
            <details>
              <summary>承認後の見え方</summary>
              <div class="post">
                <Markdown source={proposal.proposed_body_md ?? ""} />
              </div>
            </details>
          )}

          <h2>判断</h2>
          {!stale && (
            <Form action={`/proposals/${proposal.id}/approve`} csrf={csrf}>
              <button class="main">{proposal.action === "delete" ? "承認して削除する" : "承認する"}</button>
            </Form>
          )}
          {!stale && proposal.action !== "delete" && (
            <details>
              <summary>直して承認する</summary>
              <Form action={`/proposals/${proposal.id}/approve-edited`} csrf={csrf}>
                <EditFields
                  title={proposal.proposed_title ?? ""}
                  tags={proposal.proposed_tags.join(", ")}
                  body_md={proposal.proposed_body_md ?? ""}
                />
                <button class="main">直した内容で承認する</button>
              </Form>
            </details>
          )}
          <Form action={`/proposals/${proposal.id}/reject`} csrf={csrf}>
            <label>
              却下の理由（任意）
              <br />
              <input name="note" maxlength={500} />
            </label>
            <label>
              <input type="checkbox" name="requeue" value="1" checked={stale} />{" "}
              根拠をもう一度編纂する
            </label>
            <button>却下する</button>
          </Form>
        </>
      )}
    </Page>
  );
};
