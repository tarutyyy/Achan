import { appendFile, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Log } from "./hub.ts";

/**
 * 受け取った日ごとのファイルに、ログを書き足す。
 * 同じログは必ず同じファイルに入るので、そのファイルだけを見れば重複を防げる。
 */
export async function archive(dir: string, logs: Log[]): Promise<number> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  let added = 0;
  for (const [day, group] of Map.groupBy(logs, dayOf)) {
    const path = join(dir, `${day}.jsonl`);
    const saved = await readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return "";
      throw error;
    });
    const known = new Set(saved.split("\n").map(idOf));
    const fresh = group.filter((log) => !known.has(log.id));
    if (fresh.length === 0) continue;
    // 前回の書き込みが途中で切れていても、次の行とつながらないようにする
    const separator = saved === "" || saved.endsWith("\n") ? "" : "\n";
    const lines = fresh.map((log) => `${JSON.stringify(log)}\n`).join("");
    await appendFile(path, separator + lines, { mode: 0o600 });
    added += fresh.length;
  }
  return added;
}

const dayOf = (log: Log) =>
  new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo" }).format(log.received_at);

function idOf(line: string): unknown {
  try {
    return (JSON.parse(line) as { id?: unknown }).id;
  } catch {
    return undefined;
  }
}
