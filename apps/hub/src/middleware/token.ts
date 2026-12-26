import type { Role } from "@agent-chan/shared";
import type { MiddlewareHandler } from "hono";
import { authenticateToken, type Principal } from "../db/tokens.ts";

export type TokenEnv = { Bindings: Cloudflare.Env; Variables: { principal: Principal } };

/** 固定トークンを確かめ、決められた役割のどれかだけを通す。 */
export function requireToken(...roles: Role[]): MiddlewareHandler<TokenEnv> {
  return async (c, next) => {
    const token = /^Bearer +(\S+)$/i.exec(c.req.header("Authorization") ?? "")?.[1];
    const principal = token ? await authenticateToken(c.env.DB, token, Date.now()) : null;
    if (!principal) {
      return c.json({ error: { code: "UNAUTHORIZED" } }, 401, { "WWW-Authenticate": "Bearer" });
    }
    if (!roles.includes(principal.role)) return c.json({ error: { code: "FORBIDDEN" } }, 403);
    c.set("principal", principal);
    await next();
  };
}
