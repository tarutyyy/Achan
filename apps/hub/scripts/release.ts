// 本番へ公開する。準備が足りなければ、何も送らずに止まる。
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const run = (command: string, ...args: string[]) => execFileSync(command, args, { stdio: "inherit" });

const config = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
const problems = [
  config.includes("00000000-0000-0000-0000-000000000000") && "database_idが仮の値のままです",
  !/"routes"\s*:|"workers_dev"\s*:\s*true/.test(config) && "公開先が決まっていません",
  execFileSync("git", ["status", "--porcelain"], { encoding: "utf8" }) !== "" && "commitしていない変更があります",
].filter((problem) => problem !== false);
if (problems.length > 0) {
  console.error(["公開を中止しました。", ...problems.map((problem) => `- ${problem}`)].join("\n"));
  process.exit(1);
}

run("pnpm", "--dir", "../..", "check");
run("wrangler", "deploy", "--dry-run");
// 新しいプログラムが古い表を読まないよう、先に表を更新する
run("wrangler", "d1", "migrations", "apply", "DB", "--remote");
run("wrangler", "deploy");
