import { type Platform, PLATFORM_NAMES, PLATFORMS, speakerName } from "@agent-chan/shared";
import type {
  getLogSession,
  IngestStatus,
  listLogSessions,
  LogSource,
  searchLogs,
} from "../db/logs.ts";
import { Form } from "./form.tsx";
import { IngestList } from "./ingest.tsx";
import { Markdown, Page, sessionPath, Time } from "./layout.tsx";

type Hits = Awaited<ReturnType<typeof searchLogs>>["logs"];
type Sessions = Awaited<ReturnType<typeof listLogSessions>>["sessions"];

const Source = ({ source }: { source: LogSource }) =>
  source === "mcp" ? <span class="tag note">AIが書いた記録</span> : null;

export const LogListPage = (props: {
  query: string;
  platform?: Platform | undefined;
  error?: string | undefined;
  hits: Hits | null;
  sessions: Sessions;
  ingest?: IngestStatus[];
  next: string | null;
}) => (
  <Page title="対話ログ" section="/logs">
    <h1>対話ログ</h1>
    <p class="lead">鍵やパスワードは自動で伏せていますが、完全には防げません。</p>
    {props.ingest && <IngestList statuses={props.ingest} />}
    <form class="search" action="/logs">
      <input name="q" value={props.query} aria-label="検索語" placeholder="検索する語（3文字以上を1つ）" />
      <select name="platform" aria-label="サービス">
        <option value="">すべて</option>
        {PLATFORMS.map((platform) => (
          <option value={platform} selected={platform === props.platform}>
            {PLATFORM_NAMES[platform]}
          </option>
        ))}
      </select>
      <button>検索</button>
    </form>
    {props.error && <p class="alert">{props.error}</p>}
    {props.hits ? (
      <ul class="rows">
        {props.hits.map((hit) => (
          <li>
            <a
              class="title"
              href={`${sessionPath(hit.platform, hit.session_id)}?from_turn=${hit.turn_index}`}
            >
              {hit.session_title ?? hit.session_id}
            </a>{" "}
            <Source source={hit.source} />
            <p>{hit.snippet}</p>
            <p class="meta">
              {hit.role === "user" ? `${PLATFORM_NAMES[hit.platform]} ・ 自分` : speakerName(hit)} ・{" "}
              <Time at={hit.at} />
            </p>
          </li>
        ))}
      </ul>
    ) : (
      <ul class="rows">
        {props.sessions.map((session) => (
          <li>
            {session.is_blank ? (
              <span class="title">{session.session_title ?? session.session_id}</span>
            ) : (
              <a class="title" href={sessionPath(session.platform, session.session_id)}>
                {session.session_title ?? session.session_id}
              </a>
            )}{" "}
            <Source source={session.source} />
            {session.is_blank === 1 && <span class="tag">本文なし</span>}
            <p class="meta">
              {PLATFORM_NAMES[session.platform]} ・ {session.message_count}件 ・{" "}
              <Time at={session.last_at} />
            </p>
          </li>
        ))}
      </ul>
    )}
    {(props.hits ?? props.sessions).length === 0 && <p class="empty">記録はありません。</p>}
    {props.next && <a href={`/logs?${props.next}`}>続き</a>}
  </Page>
);

export const LogSessionPage = ({
  session,
}: {
  session: Awaited<ReturnType<typeof getLogSession>>;
}) => {
  const path = sessionPath(session.platform, session.session_id);
  return (
    <Page title={session.session_title ?? "会話"} section="/logs">
      <p class="meta">
        {PLATFORM_NAMES[session.platform]} ・ {session.session_id}
      </p>
      <h1>{session.session_title ?? "題名のない会話"}</h1>
      {session.messages.map((message) => (
        <article class="post">
          <header>
            {message.turn_index} ：{" "}
            <b>
              {message.role === "user"
                ? "自分"
                : speakerName({ platform: session.platform, model: message.model })}
            </b>
            {message.message_at && (
              <>
                {" "}
                ：<Time at={message.message_at} />
              </>
            )}{" "}
            <Source source={message.source} />
          </header>
          <Markdown source={message.content} />
          {message.truncated && <p class="meta">（長いため、続きは次のページ）</p>}
        </article>
      ))}
      {session.next_cursor && (
        <a href={`${path}?cursor=${encodeURIComponent(session.next_cursor)}`}>続きを読む</a>
      )}
      <h2>操作</h2>
      <a href={`${path}/delete`}>この会話を削除する</a>
    </Page>
  );
};

export const LogDeletePage = (props: {
  platform: Platform;
  sessionId: string;
  title: string | null;
  csrf: string;
}) => (
  <Page title="会話の削除" section="/logs">
    <h1>この会話を削除しますか？</h1>
    <p>
      {PLATFORM_NAMES[props.platform]} ・ {props.title ?? props.sessionId}
    </p>
    <ul>
      <li>本文と題名を消します。画面、検索、編纂に出なくなります。元には戻せません。</li>
      <li>この会話の続きが届いても、これからは保存しません。</li>
      <li>すでにWikiや投稿に書かれた内容は消えません。</li>
      <li>自宅サーバーに退避した記録は消えません。Cloudflareの復元用の控えには、最大30日残ります。</li>
    </ul>
    <Form action="/logs/delete-session" csrf={props.csrf}>
      <input type="hidden" name="platform" value={props.platform} />
      <input type="hidden" name="session_id" value={props.sessionId} />
      <button class="danger">削除する</button>
      <a href={sessionPath(props.platform, props.sessionId)}>やめる</a>
    </Form>
  </Page>
);
