import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";
import { text } from "node:stream/consumers";
import { Client, type Config } from "./client.ts";
import { sendAll } from "./send.ts";
import { isSessionId, Sessions } from "./state.ts";

const VERSION = "0.1.0";
/** 会話ファイルへの書き込みは、フックより少し遅れることがある。 */
const SETTLE_MS = 1_500;

const configPath =
  process.env.ACHAN_HOOK_CONFIG ?? join(homedir(), ".config/agent-chan/claude-code-hook.json");
const stateDir = process.env.ACHAN_HOOK_STATE ?? join(homedir(), ".local/state/agent-chan/claude-code");

const readConfig = async () => JSON.parse(await readFile(configPath, "utf8")) as Config;

const isInside = (path: string, dir: string) =>
  resolve(path) === resolve(dir) || resolve(path).startsWith(resolve(dir) + sep);

/** Claude Codeから呼ばれる。印だけを付けて、送信は別のプロセスに任せ、すぐに終わる。 */
async function onHook() {
  const input = JSON.parse(await text(process.stdin)) as Record<string, unknown>;
  const { session_id, transcript_path } = input;
  if (!isSessionId(session_id) || typeof transcript_path !== "string") return;

  const config = await readConfig();
  const places = [input.cwd, process.env.CLAUDE_PROJECT_DIR].filter((v) => typeof v === "string");
  await new Sessions(stateDir).touch({
    session_id,
    path: transcript_path,
    excluded:
      process.env.ACHAN_SKIP === "1" ||
      places.some((place) => (config.exclude_dirs ?? []).some((dir) => isInside(place, dir))),
    now: Date.now(),
  });
  spawn(process.execPath, [process.argv[1]!, "send"], { detached: true, stdio: "ignore" }).unref();
}

async function onSend() {
  await new Promise((done) => setTimeout(done, SETTLE_MS));
  const report = await sendAll(new Sessions(stateDir), new Client(await readConfig()), {
    now: Date.now(),
    version: VERSION,
  });
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  await writeFile(
    join(stateDir, "last-run.json"),
    JSON.stringify({ at: new Date().toISOString(), ...report }),
    { mode: 0o600 },
  );
}

try {
  await (process.argv[2] === "send" ? onSend() : onHook());
} catch {
  // 記録に失敗しても、Claude Codeの作業は止めない
}
// 2で終わるとClaude Codeが作業を続けようとするため、必ず0で終える
process.exitCode = 0;
