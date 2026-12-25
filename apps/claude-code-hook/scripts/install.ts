// 使い方: pnpm hook:install [--url https://…]  ／  pnpm hook:uninstall
// Wikiの見出しも会話の開始時に渡すときは、続けて pnpm hook:install --wiki を実行し、agentのトークンを渡す。
// トークンは標準入力から受け取る。引数にすると、コマンドの履歴に残るため。
import { copyFile, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { accessSync, constants, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { text } from "node:stream/consumers";
import { parseArgs } from "node:util";
import { build } from "esbuild";
import { type Settings, withHook, withoutHook } from "./settings.ts";

const { values } = parseArgs({
  options: {
    url: { type: "string", default: "https://achan.tarutyyy.boo" },
    wiki: { type: "boolean", default: false },
    uninstall: { type: "boolean", default: false },
  },
});
const settingsPath = join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"), "settings.json");
const configPath = join(homedir(), ".config/agent-chan/claude-code-hook.json");
const script = join(homedir(), ".local/share/agent-chan/claude-code-hook.mjs");

async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch (error) {
    // 壊れた設定を空とみなして上書きしないよう、「ない」とき以外は止める
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function writePrivate(path: string, content: string) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(`${path}.tmp`, content, { mode: 0o600 });
  await rename(`${path}.tmp`, path);
}

/** 開発環境のnodeはいつか消えるので、普段使いのnodeを選ぶ。 */
function findNode(): string {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    const path = join(dir, "node");
    try {
      accessSync(path, constants.X_OK);
      if (!realpathSync(path).startsWith("/nix/store/")) return path;
    } catch {}
  }
  throw new Error("Nixの外にnodeが見つかりません。Node.jsを入れてからやり直してください");
}

async function saveSettings(change: (settings: Settings) => Settings) {
  const settings = await readJson<Settings>(settingsPath);
  if (settings) await copyFile(settingsPath, `${settingsPath}.before-achan`);
  // 設定ファイルが別の場所へのリンクなら、リンクを壊さず、その先を書き換える
  const target = settings ? realpathSync(settingsPath) : settingsPath;
  await writePrivate(target, `${JSON.stringify(change(settings ?? {}), null, 2)}\n`);
}

if (values.uninstall) {
  await saveSettings((settings) => withoutHook(settings, script));
  await rm(script, { force: true });
  await rm(configPath, { force: true });
  console.log("記録を止めました。使っていたトークンも、pnpm tokens revoke で失効させてください");
} else {
  const node = findNode();
  const config = await readJson<Record<string, unknown>>(configPath);
  const token = process.stdin.isTTY ? "" : (await text(process.stdin)).trim();
  if (!token && !config) throw new Error("ingest用のトークンを標準入力で渡してください");
  if (values.wiki && !config) throw new Error("先に、--wikiを付けずに記録の設定を済ませてください");
  if (values.wiki && !token) throw new Error("agent用のトークンを標準入力で渡してください");
  const tokens = token ? { [values.wiki ? "read_token" : "token"]: token } : {};
  const next = { exclude_dirs: [], ...config, url: values.url, ...tokens };

  await build({
    entryPoints: [join(import.meta.dirname, "../src/main.ts")],
    outfile: script,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    logLevel: "error",
  });
  await writePrivate(configPath, `${JSON.stringify(next, null, 2)}\n`);
  const showsWiki = "read_token" in next;
  await saveSettings((settings) => withHook(settings, node, script, showsWiki));
  console.log(`Claude Codeの会話を ${values.url} に記録します。次の応答から始まります`);
  if (showsWiki) console.log("次に始める会話から、Wikiの見出しをClaudeに渡します");
}
