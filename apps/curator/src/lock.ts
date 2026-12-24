import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

/** 1回の編纂がこれより長くかかることはない。 */
const STALE_MS = 3 * 60 * 60_000;

/** 二重起動を防ぐ。ほかで動いていればnullを返す。 */
export async function withLock<T>(path: string, run: () => Promise<T>): Promise<T | null> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  if (!(await acquire(path))) {
    if (await isHeld(path)) return null;
    await rm(path, { force: true });
    if (!(await acquire(path))) return null;
  }
  try {
    return await run();
  } finally {
    await rm(path, { force: true });
  }
}

const acquire = (path: string) =>
  writeFile(path, String(process.pid), { flag: "wx" }).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === "EEXIST") return false;
      throw error;
    },
  );

/** 電源が切れるなどして残ったものは、動いているとみなさない。 */
async function isHeld(path: string): Promise<boolean> {
  try {
    if ((await stat(path)).mtimeMs < Date.now() - STALE_MS) return false;
    process.kill(Number(await readFile(path, "utf8")), 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
