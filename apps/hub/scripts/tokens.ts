// 固定トークンの発行・一覧・失効。--remoteを付けると本番、付けなければ手元のデータベースを操作する。
import { ROLES, type Role } from "@agent-chan/shared";
import { execFileSync } from "node:child_process";
import { parseArgs } from "node:util";
import { sha256Hex } from "../src/db/util.ts";
import { generateToken } from "../src/token.ts";

const USAGE = `使い方:
  pnpm tokens issue <agent_id> <${ROLES.join("|")}> [--remote]
  pnpm tokens list [--remote]
  pnpm tokens revoke <id> [--remote]`;

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { remote: { type: "boolean", default: false } },
});

function execute(sql: string): Record<string, unknown>[] {
  const target = values.remote ? "--remote" : "--local";
  const output = execFileSync("wrangler", ["d1", "execute", "DB", target, "--json", "--command", sql], {
    encoding: "utf8",
    stdio: ["inherit", "pipe", "inherit"],
  });
  return JSON.parse(output)[0].results;
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const [command, first = "", second = ""] = positionals;
// 値はSQLに直接埋め込むため、使える文字を先に絞る
if (command === "issue") {
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(first)) fail("agent_idは英小文字・数字・-の40文字までです");
  if (!ROLES.includes(second as Role)) fail(USAGE);
  const token = generateToken();
  execute(
    `INSERT INTO api_tokens (id, agent_id, role, token_hash, created_at)
     VALUES ('${crypto.randomUUID()}', '${first}', '${second}', '${await sha256Hex(token)}', ${Date.now()})`,
  );
  console.error("次のトークンは、もう一度表示できません。");
  console.log(token);
} else if (command === "list") {
  const time = (column: string) => `datetime(${column} / 1000, 'unixepoch') AS ${column}`;
  console.table(
    execute(
      `SELECT id, agent_id, role, ${["created_at", "last_used_at", "revoked_at"].map(time).join(", ")}
       FROM api_tokens ORDER BY api_tokens.created_at`,
    ),
  );
} else if (command === "revoke") {
  if (!/^[0-9a-f-]{36}$/.test(first)) fail(USAGE);
  const revoked = execute(
    `UPDATE api_tokens SET revoked_at = ${Date.now()}
     WHERE id = '${first}' AND revoked_at IS NULL RETURNING id`,
  );
  if (revoked.length === 0) fail("使えるトークンが見つかりません");
  console.error("失効させました。");
} else {
  fail(USAGE);
}
