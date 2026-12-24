// 使い方: pnpm curator:install [--url https://…]
// curator用のトークンは標準入力から受け取る。引数にすると、コマンドの履歴に残るため。
import { accessSync, constants, realpathSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { text } from "node:stream/consumers";
import { parseArgs } from "node:util";
import { units } from "./units.ts";

const { values } = parseArgs({ options: { url: { type: "string", default: "https://achan.tarutyyy.boo" } } });

/** 開発環境のものはいつか消えるので、普段使いのものを選ぶ。 */
function find(command: string): string {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    const path = join(dir, command);
    try {
      accessSync(path, constants.X_OK);
      if (!realpathSync(path).startsWith("/nix/store/")) return path;
    } catch {}
  }
  throw new Error(`Nixの外に ${command} が見つかりません。入れてからやり直してください`);
}

async function save(path: string, content: string) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content, { mode: 0o600 });
}

const config = join(homedir(), ".config/agent-chan/curator.json");
const saved = await readFile(config, "utf8").then(JSON.parse, (error: NodeJS.ErrnoException) => {
  if (error.code === "ENOENT") return null;
  throw error;
});
const token = process.stdin.isTTY ? "" : (await text(process.stdin)).trim();
if (!token && !saved) throw new Error("curator用のトークンを標準入力で渡してください");
await save(config, `${JSON.stringify({ model: "sonnet", ...saved, url: values.url, ...(token && { token }) }, null, 2)}\n`);

const files = units({
  node: find("node"),
  claudeDir: dirname(find("claude")),
  script: resolve(import.meta.dirname, "../src/main.ts"),
  envFile: join(homedir(), ".config/agent-chan/curator.env"),
});
for (const [name, content] of Object.entries(files)) {
  await save(join(homedir(), ".config/systemd/user", name), content);
}
console.log(`準備ができました。まず予行で確かめてください: pnpm curator --dry-run
よければ、1日1回の実行を始めます:
  systemctl --user daemon-reload
  systemctl --user enable --now agent-chan-curator.timer`);
