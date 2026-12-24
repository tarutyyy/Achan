import { env } from "cloudflare:test";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../src/index.ts";

const TEAM = "team.cloudflareaccess.com";
const AUD = "a".repeat(64);
const OWNER = "owner@example.com";
const settings = { ...env, ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD, OWNER_EMAIL: OWNER };

type Keys = Awaited<ReturnType<typeof generateKeyPair>>;
let keys: Keys;
let otherKeys: Keys;
let published: { kid: string; keys: Keys }[];

beforeAll(async () => {
  [keys, otherKeys] = await Promise.all([generateKeyPair("RS256"), generateKeyPair("RS256")]);
});
beforeEach(() => {
  published = [{ kid: "k1", keys }];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    expect(String(input instanceof Request ? input.url : input)).toBe(`https://${TEAM}/cdn-cgi/access/certs`);
    const jwks = published.map(async (k) => ({ ...(await exportJWK(k.keys.publicKey)), kid: k.kid, alg: "RS256" }));
    return Response.json({ keys: await Promise.all(jwks) });
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const sign = (claims: Record<string, unknown> = {}, options: { key?: Keys; kid?: string } = {}) => {
  const now = Math.floor(Date.now() / 1000);
  const base = { iss: `https://${TEAM}`, aud: [AUD], email: OWNER, iat: now, exp: now + 600 };
  return new SignJWT({ ...base, ...claims })
    .setProtectedHeader({ alg: "RS256", kid: options.kid ?? "k1" })
    .sign((options.key ?? keys).privateKey);
};
const open = async (headers: Record<string, string>, bindings: object = settings, url = "https://hub.test/") =>
  (await app.request(url, { headers }, bindings)).status;
const openWith = async (jwt: string, bindings?: object) => open({ "Cf-Access-Jwt-Assertion": jwt }, bindings);

describe("管理画面のログイン", () => {
  it("オーナーは入れる。メールの大文字と小文字は区別しない", async () => {
    expect(await openWith(await sign())).toBe(200);
    expect(await openWith(await sign({ email: "Owner@Example.com" }))).toBe(200);
  });

  it("メールのヘッダやCookieだけでは入れない", async () => {
    expect(await open({})).toBe(403);
    expect(await open({ "Cf-Access-Authenticated-User-Email": OWNER })).toBe(403);
    expect(await open({ cookie: `CF_Authorization=${await sign()}` })).toBe(403);
  });

  it("別の人、別のアプリ、別の組織、期限切れ、メールなしは入れない", async () => {
    const past = Math.floor(Date.now() / 1000) - 60;
    for (const claims of [
      { email: "other@example.com" },
      { email: undefined, common_name: "service" },
      { email: [OWNER] },
      { aud: ["b".repeat(64)] },
      { iss: "https://evil.cloudflareaccess.com" },
      { exp: past },
      { exp: undefined },
      { nbf: past + 3600 },
    ]) {
      expect(await openWith(await sign(claims)), JSON.stringify(claims)).toBe(403);
    }
  });

  it("別の鍵の署名と、署名なしは入れない", async () => {
    expect(await openWith(await sign({}, { key: otherKeys }))).toBe(403);
    const [, payload] = (await sign()).split(".");
    const none = btoa(JSON.stringify({ alg: "none", kid: "k1" })).replaceAll("=", "");
    expect(await openWith(`${none}.${payload}.`)).toBe(403);
    expect(await openWith("x")).toBe(403);
  });

  it("設定が足りなければ、正しい署名でも入れない", async () => {
    const jwt = await sign();
    for (const name of ["ACCESS_TEAM_DOMAIN", "ACCESS_AUD", "OWNER_EMAIL"]) {
      expect(await openWith(jwt, { ...settings, [name]: "" })).toBe(403);
    }
  });

  it("手元用の設定は、localhostでだけ効く", async () => {
    const dev = { ...env, DEV_ALLOW_ADMIN: "true" };
    expect(await open({}, dev, "http://localhost:8787/")).toBe(200);
    expect(await open({}, dev, "https://hub.test/")).toBe(403);
    expect(await open({}, dev, "https://localhost.evil.test/")).toBe(403);
    expect(await open({}, env, "http://localhost:8787/")).toBe(403);
  });

  it("知らない経路も、オーナー以外には403を返す", async () => {
    expect(await open({}, settings, "https://hub.test/wiki/secret")).toBe(403);
    expect(await open({}, settings, "https://hub.test/api/admin/x")).toBe(403);
  });

  it("画面に、埋め込みや外部の読み込みを防ぐ設定が付く", async () => {
    const response = await app.request("/", { headers: { "Cf-Access-Jwt-Assertion": await sign() } }, settings);
    expect(response.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(response.headers.get("x-frame-options")).toBe("DENY");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  // 時計を進めて取得した鍵が残るため、最後に置く
  it("鍵が交代しても、新しい鍵を取り直して入れる", async () => {
    expect(await openWith(await sign())).toBe(200);
    published = [{ kid: "k2", keys: otherKeys }];
    vi.useFakeTimers({ now: Date.now() + 60_000, toFake: ["Date"] });
    expect(await openWith(await sign({}, { key: otherKeys, kid: "k2" }))).toBe(200);
  });
});
