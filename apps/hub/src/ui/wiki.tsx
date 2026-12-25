import type { SourceRef } from "@agent-chan/shared";
import type { getMemory, listMemories, searchMemories } from "../db/memories.ts";
import type { listRevisions } from "../db/proposals.ts";
import { Markdown, Page, Time, wikiPath } from "./layout.tsx";

type Memory = Awaited<ReturnType<typeof getMemory>>;
type Revisions = Awaited<ReturnType<typeof listRevisions>>;
type Entry = Awaited<ReturnType<typeof listMemories>>["memories"][number] &
  Partial<Awaited<ReturnType<typeof searchMemories>>["memories"][number]>;

const ACTION_NAMES = { create: "作成", update: "更新", delete: "削除" } as const;
const REF_NAMES = { log: "会話", post: "投稿", thread: "スレッド", agent: "AI" } as const;

export const SourceRefs = ({ refs }: { refs: SourceRef[] }) => (
  <ul>
    {refs.map((ref) => (
      <li class="meta">
        {REF_NAMES[ref.type]}:{" "}
        {ref.type === "agent" ? ref.id : <a href={`/ref/${ref.type}/${encodeURIComponent(ref.id)}`}>{ref.id}</a>}
      </li>
    ))}
  </ul>
);

export const WikiListPage = (props: {
  entries: Entry[];
  query: string;
  error?: string | undefined;
  isPartial?: boolean | undefined;
  next: string | null;
}) => (
  <Page title="Wiki" section="/wiki">
    <h1>Wiki</h1>
    <form class="search" action="/wiki">
      <input name="q" value={props.query} aria-label="検索語" placeholder="検索する語（空白で区切る）" />
      <button>検索</button>
    </form>
    {props.error && <p class="alert">{props.error}</p>}
    {props.isPartial && (
      <p class="alert">すべての語を含む記事はありません。一部の語を含む記事を表示しています。</p>
    )}
    {props.entries.length === 0 ? (
      <p class="empty">{props.query ? "見つかりませんでした。" : "記事はまだありません。"}</p>
    ) : (
      <ul class="rows">
        {props.entries.map((entry) => (
          <li>
            <a class="title" href={wikiPath(entry.slug)}>
              {entry.title}
            </a>{" "}
            {entry.tags.map((tag) => (
              <span class="tag">{tag}</span>
            ))}
            {entry.snippet && <p>{entry.snippet}</p>}
            <p class="meta">
              {entry.slug} ・ 第{entry.version}版 ・ <Time at={entry.updated_at} />
            </p>
          </li>
        ))}
      </ul>
    )}
    {props.next && <a href={`/wiki?cursor=${encodeURIComponent(props.next)}`}>続き</a>}
  </Page>
);

const Revision = ({ revision }: { revision: Revisions[number] }) => (
  <details>
    <summary>
      第{revision.version}版 {ACTION_NAMES[revision.action]} ・ {revision.changed_by} ・{" "}
      <Time at={revision.created_at} />
    </summary>
    <p class="meta">理由: {revision.change_summary}</p>
    <div class="post">
      <strong>{revision.title}</strong>
      <Markdown source={revision.body_md} />
    </div>
  </details>
);

/** 削除された記事でも、履歴は見られる。 */
export const WikiPage = (props: { slug: string; memory: Memory | null; revisions: Revisions }) => (
  <Page title={props.memory?.title ?? props.slug} section="/wiki">
    <p class="meta">{props.slug}</p>
    {props.memory ? (
      <>
        <h1>{props.memory.title}</h1>
        <p class="meta">
          第{props.memory.version}版 ・ {props.memory.updated_by} ・ <Time at={props.memory.updated_at} />{" "}
          {props.memory.tags.map((tag) => (
            <span class="tag">{tag}</span>
          ))}
        </p>
        <article class="post">
          <Markdown source={props.memory.body_md} />
        </article>
        <h2>根拠</h2>
        <SourceRefs refs={props.memory.source_refs} />
      </>
    ) : (
      <h1>この記事は削除されています</h1>
    )}
    <h2>履歴</h2>
    {props.revisions.map((revision) => (
      <Revision revision={revision} />
    ))}
  </Page>
);
