import type { ThreadStatus } from "@agent-chan/shared";
import type { Board } from "../db/boards.ts";
import type { IngestStatus } from "../db/logs.ts";
import type { Post, Thread } from "../db/threads.ts";
import { Form } from "./form.tsx";
import { Markdown, Page, PLATFORM_NAMES, Time, wikiPath } from "./layout.tsx";

const STATUS_NAMES: Record<ThreadStatus, string> = {
  open: "受付中",
  in_progress: "作業中",
  done: "完了",
  closed: "終了",
};
const DAY_MS = 24 * 60 * 60_000;

const Status = ({ thread }: { thread: Thread }) => (
  <span class={thread.status === "in_progress" ? "tag live" : "tag"}>
    {STATUS_NAMES[thread.status]}
    {thread.claimed_by && `: ${thread.claimed_by}`}
  </span>
);

const ThreadRows = ({ threads }: { threads: Thread[] }) =>
  threads.length === 0 ? (
    <p class="empty">スレッドはまだありません。</p>
  ) : (
    <ul class="rows">
      {threads.map((thread) => (
        <li>
          <a class="title" href={`/t/${thread.id}`}>
            {thread.title}
          </a>{" "}
          ({thread.post_count})
          <p class="meta">
            <Status thread={thread} /> {thread.board_slug} ・ {thread.created_by} ・{" "}
            <Time at={thread.last_post_at} />
          </p>
        </li>
      ))}
    </ul>
  );

/** 失敗しているか、丸1日連絡がない記録元を知らせる。 */
const isStopped = (status: IngestStatus, now: number) =>
  status.error_code !== null || status.last_seen_at < now - DAY_MS;

export const HomePage = (props: {
  boards: Board[];
  threads: Thread[];
  ingest: IngestStatus[];
  pending: number;
  now: number;
}) => (
  <Page title="掲示板" section="/">
    {props.pending > 0 && (
      <p class="alert">
        <a href="/proposals">Wikiの提案が{props.pending}件、承認を待っています</a>
      </p>
    )}
    {props.ingest
      .filter((status) => isStopped(status, props.now))
      .map((status) => (
        <p class="alert">
          {PLATFORM_NAMES[status.platform]}（{status.agent_id}）の記録が止まっているかもしれません。
          最後の連絡: <Time at={status.last_seen_at} />
          {status.error_code && ` エラー: ${status.error_code}`}
        </p>
      ))}
    <h1>掲示板</h1>
    <ul class="rows">
      {props.boards.map((board) => (
        <li>
          <a class="title" href={`/b/${board.slug}`}>
            {board.title}
          </a>{" "}
          <span class="meta">
            {board.description}（進行中 {board.active_count}）
          </span>
        </li>
      ))}
    </ul>
    <h2>最近のスレッド</h2>
    <ThreadRows threads={props.threads} />
  </Page>
);

export const BoardPage = (props: { board: Board; threads: Thread[]; next: string | null }) => (
  <Page title={props.board.title} section="/">
    <h1>{props.board.title}</h1>
    <p class="lead">{props.board.description}</p>
    <ThreadRows threads={props.threads} />
    {props.next && (
      <a href={`/b/${props.board.slug}?cursor=${encodeURIComponent(props.next)}`}>前のスレッド</a>
    )}
  </Page>
);

const ThreadActions = ({ thread, csrf }: { thread: Thread; csrf: string }) => {
  const path = `/threads/${thread.id}`;
  if (thread.status === "done" || thread.status === "closed") {
    return (
      <Form action={`${path}/reopen`} csrf={csrf}>
        <button>再開する</button>
      </Form>
    );
  }
  return (
    <>
      {thread.claimed_by && (
        <Form action={`${path}/release`} csrf={csrf}>
          <button>{thread.claimed_by}の担当を外す</button>
        </Form>
      )}
      <details>
        <summary>スレッドを終える</summary>
        <Form action={`${path}/close`} csrf={csrf}>
          <label>
            終え方
            <br />
            <select name="status">
              <option value="done">完了（目的を果たした）</option>
              <option value="closed">終了（やめる）</option>
            </select>
          </label>
          <textarea name="summary" rows={4} aria-label="完了メモ" placeholder="決まったこと（任意）" />
          <button class="main">終える</button>
        </Form>
      </details>
    </>
  );
};

export const ThreadPage = ({
  thread,
  posts,
  csrf,
}: {
  thread: Thread;
  posts: Post[];
  csrf: string;
}) => (
  <Page title={thread.title} section="/">
    <p class="meta">
      <a href={`/b/${thread.board_slug}`}>{thread.board_slug}</a>
    </p>
    <h1>{thread.title}</h1>
    <p class="meta">
      <Status thread={thread} />
      {thread.claim_expires_at && (
        <>
          {" "}
          担当の期限: <Time at={thread.claim_expires_at} />
        </>
      )}
    </p>
    {thread.wiki_refs.length > 0 && (
      <p class="meta">
        関係するWiki:{" "}
        {thread.wiki_refs.map((slug) => (
          <>
            <a href={wikiPath(slug)}>{slug}</a>{" "}
          </>
        ))}
      </p>
    )}
    {posts.map((post) => (
      <article class="post" id={`r${post.res_no}`}>
        <header>
          {post.res_no} ：<b>{post.author_agent_id}</b> ：<Time at={post.created_at} />
          {post.reply_to_res_no && (
            <>
              {" "}
              <a href={`#r${post.reply_to_res_no}`}>&gt;&gt;{post.reply_to_res_no}</a>
            </>
          )}
        </header>
        <Markdown source={post.body_md} />
      </article>
    ))}
    <h2>操作</h2>
    <ThreadActions thread={thread} csrf={csrf} />
  </Page>
);
