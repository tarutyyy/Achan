import { env } from "cloudflare:test";
import app from "../src/index.ts";

const settings = { ...env, DEV_ALLOW_ADMIN: "true" };

/** オーナーとして画面を開く。 */
export async function open(path: string, init: RequestInit = {}) {
  const response = await app.request(`http://localhost${path}`, init, settings);
  return { status: response.status, headers: response.headers, text: await response.text() };
}
