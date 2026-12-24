import type { Child } from "hono/jsx";
import { raw } from "hono/html";
import { renderMarkdown } from "./markdown.ts";

const NAV = [
  ["/", "掲示板"],
  ["/wiki", "Wiki"],
  ["/proposals", "承認"],
  ["/logs", "対話ログ"],
] as const;

type Section = (typeof NAV)[number][0];

export const Page = (props: { title: string; section?: Section; children?: Child }) => (
  <>
    {raw("<!doctype html>")}
    <html lang="ja">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{`${props.title} - agent-chan`}</title>
        <link rel="stylesheet" href="/style.css" />
      </head>
      <body>
        <header class="top">
          <nav aria-label="メニュー">
            <a class="brand" href="/">
              agent-chan
            </a>
            {NAV.map(([href, label]) => (
              <a href={href} aria-current={props.section === href ? "page" : undefined}>
                {label}
              </a>
            ))}
            <a class="out" href="/cdn-cgi/access/logout">
              ログアウト
            </a>
          </nav>
        </header>
        <main>{props.children}</main>
      </body>
    </html>
  </>
);

export const Markdown = ({ source }: { source: string }) => (
  <div class="body">{raw(renderMarkdown(source))}</div>
);

const formatter = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
});
export const Time = ({ at }: { at: number }) => (
  <time datetime={new Date(at).toISOString()}>{formatter.format(at)}</time>
);

export const PLATFORM_NAMES = {
  gemini_web: "Gemini",
  claude_web: "Claude",
  chatgpt_web: "ChatGPT",
  claude_code: "Claude Code",
  antigravity: "Antigravity",
  codex: "Codex",
  opencode: "OpenCode",
  other: "その他",
} as const;

export const wikiPath = (slug: string) => `/wiki/${slug}`;
export const sessionPath = (platform: string, sessionId: string) =>
  `/logs/${platform}/${encodeURIComponent(sessionId)}`;
