import { CuratorError, type Hub } from "./hub.ts";

const EXPIRY_NOTICE_MS = 30 * 24 * 60 * 60_000;

/** 編纂の結果をHubに知らせる。失敗したままだと、オーナーが気づけないため。 */
export async function runAndReport<T>(
  hub: Pick<Hub, "heartbeat">,
  work: () => Promise<T>,
  expiresAt: () => number | null,
): Promise<T> {
  let result: T;
  try {
    result = await work();
  } catch (error) {
    const code = error instanceof CuratorError ? error.code : "INTERNAL";
    // 知らせることにも失敗したら、元の失敗のほうを伝える
    await hub.heartbeat(code).catch(() => {});
    throw error;
  }
  const expiry = expiresAt();
  const soon = expiry !== null && expiry < Date.now() + EXPIRY_NOTICE_MS;
  await hub.heartbeat(soon ? "LOGIN_EXPIRES_SOON" : undefined);
  return result;
}
