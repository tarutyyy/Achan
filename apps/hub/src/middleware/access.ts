import type { MiddlewareHandler } from "hono";
import { createRemoteJWKSet, jwksCache, type JWKSCacheInput, jwtVerify } from "jose";

type AccessConfig = { teamDomain: string; audience: string; ownerEmail: string };

const LOCAL_HOSTS = ["localhost", "127.0.0.1"];

// 取得した公開鍵だけを要求の間で使い回す。通信そのものは要求をまたげない
let cachedKeys: JWKSCacheInput = {};

function readConfig(env: Cloudflare.Env): AccessConfig | null {
  const { ACCESS_TEAM_DOMAIN: teamDomain, ACCESS_AUD: audience, OWNER_EMAIL: ownerEmail } = env;
  return teamDomain && audience && ownerEmail ? { teamDomain, audience, ownerEmail } : null;
}

async function isOwner(jwt: string, config: AccessConfig): Promise<boolean> {
  const issuer = `https://${config.teamDomain}`;
  const keys = createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`), {
    [jwksCache]: cachedKeys,
  });
  try {
    const { payload } = await jwtVerify<{ email?: unknown }>(jwt, keys, {
      issuer,
      audience: config.audience,
      algorithms: ["RS256"],
      requiredClaims: ["exp", "email"],
    });
    return (
      typeof payload.email === "string" &&
      payload.email.toLowerCase() === config.ownerEmail.toLowerCase()
    );
  } catch (error) {
    console.warn("Accessの確認に失敗:", error instanceof Error ? error.message : error);
    return false;
  }
}

/** Cloudflare Accessの署名を確かめ、オーナーだけを通す。設定が足りなければ誰も通さない。 */
export const requireOwner: MiddlewareHandler<{ Bindings: Cloudflare.Env }> = async (c, next) => {
  const isLocal = LOCAL_HOSTS.includes(new URL(c.req.url).hostname);
  if (c.env.DEV_ALLOW_ADMIN === "true" && isLocal) return next();

  const config = readConfig(c.env);
  const jwt = c.req.header("Cf-Access-Jwt-Assertion");
  if (!config || !jwt || !(await isOwner(jwt, config))) return c.text("入れません", 403);
  await next();
};
