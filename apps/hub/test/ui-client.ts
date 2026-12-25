import { env } from "cloudflare:test";
import app from "../src/index.ts";

const settings = { ...env, DEV_ALLOW_ADMIN: "true" };

/** オーナーとして画面を開く。 */
export async function open(path: string, init: RequestInit = {}) {
  const response = await app.request(`http://localhost${path}`, init, settings);
  return { status: response.status, headers: response.headers, text: await response.text() };
}

/** 画面を開いて受け取ったCookieと値を使い、フォームを送る。 */
export async function submit(
  path: string,
  fields: Record<string, string | string[]> = {},
  options: { origin?: string | null; csrf?: string; cookie?: string } = {},
) {
  const page = await open("/");
  const cookie = page.headers.get("set-cookie")!.split(";")[0]!;
  const headers = new Headers({ cookie: options.cookie ?? cookie });
  if (options.origin !== null) headers.set("origin", options.origin ?? "http://localhost");
  const pairs = Object.entries(fields).flatMap(([name, value]) => [value].flat().map((v) => [name, v]));
  const body = new URLSearchParams([...pairs, ["_csrf", options.csrf ?? cookie.split("=")[1]!]]);
  return open(`/api/admin${path}`, { method: "POST", headers, body });
}
