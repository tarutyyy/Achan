import type { MiddlewareHandler } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { HubError } from "../errors.ts";

export type OwnerEnv = { Bindings: Cloudflare.Env; Variables: { csrf: string } };

export const CSRF_FIELD = "_csrf";
const COOKIE = "achan_csrf";
const FORMAT = /^[0-9a-f-]{36}$/;

/**
 * 別のサイトが、ログイン中のオーナーに操作を送らせるのを防ぐ。
 * 変更の操作では、送信元が自分の画面で、Cookieと同じ値がフォームに入っていることを確かめる。
 */
export const csrf: MiddlewareHandler<OwnerEnv> = async (c, next) => {
  const { origin, protocol } = new URL(c.req.url);
  const cookie = getCookie(c, COOKIE);
  const current = cookie && FORMAT.test(cookie) ? cookie : null;

  if (c.req.method !== "GET" && c.req.method !== "HEAD") {
    const sent = (await c.req.parseBody())[CSRF_FIELD];
    if (c.req.header("Origin") !== origin || !current || sent !== current) {
      throw new HubError("NOT_ALLOWED", "画面を開き直して、もう一度操作してください");
    }
  }

  const token = current ?? crypto.randomUUID();
  if (!current) {
    setCookie(c, COOKIE, token, {
      httpOnly: true,
      sameSite: "Strict",
      secure: protocol === "https:",
      path: "/",
    });
  }
  c.set("csrf", token);
  await next();
};
