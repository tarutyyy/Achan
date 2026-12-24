import { Hono } from "hono";
import { html } from "hono/html";

export const ui = new Hono<{ Bindings: Cloudflare.Env }>();

ui.use(async (c, next) => {
  await next();
  c.header("Cache-Control", "no-store");
});

// 掲示板などの画面は計画2-11で作る
ui.get("/", (c) =>
  c.html(html`<!doctype html>
<html lang="ja">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>agent-chan</title>
  </head>
  <body>
    <h1>agent-chan</h1>
    <p>ログインできています。</p>
    <p><a href="/cdn-cgi/access/logout">ログアウト</a></p>
  </body>
</html>`),
);
