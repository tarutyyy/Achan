import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { assertSubscriptionOnly, claudeRunner } from "../src/claude.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "achan-curator-"));
});
afterEach(() => {
  delete process.env.ANTHROPIC_API_KEY;
  rmSync(dir, { recursive: true });
});

/** 渡された引数と入力を書き留め、決めた返答をする偽物のclaude。 */
const runner = (reply: unknown, onExpiry?: (at: number) => void) => {
  const command = join(dir, "claude");
  writeFileSync(
    command,
    `#!${process.execPath}
const fs = require("node:fs");
fs.writeFileSync(${JSON.stringify(join(dir, "call.json"))}, JSON.stringify({
  args: process.argv.slice(2), input: fs.readFileSync(0, "utf8"), cwd: process.cwd() }));
process.stdout.write(${JSON.stringify(typeof reply === "string" ? reply : JSON.stringify(reply))});`,
  );
  chmodSync(command, 0o755);
  return claudeRunner({ model: "sonnet", command, ...(onExpiry && { onExpiry }) });
};
const call = () =>
  JSON.parse(readFileSync(join(dir, "call.json"), "utf8")) as { args: string[]; input: string; cwd: string };
const request = { system: "指示", input: "材料", schema: z.object({ n: z.int() }) };
const ok = { is_error: false, structured_output: { n: 1 } };

describe("Claude Codeの呼び出し", () => {
  it("道具、フック、MCP、会話の保存をすべて外し、材料は標準入力で渡す", async () => {
    expect(await runner(ok)(request)).toEqual({ n: 1 });
    const { args, input, cwd } = call();
    expect(args).toEqual(expect.arrayContaining(["--safe-mode", "--strict-mcp-config", "--no-session-persistence"]));
    expect(args[args.indexOf("--tools") + 1]).toBe("");
    expect(args[args.indexOf("--json-schema") + 1]).toContain("draft-07");
    expect(args.join(" ")).not.toContain("材料");
    expect(input).toBe("材料");
    expect(cwd).not.toContain("Achan");
  });

  it("公式以外の接続先なら止まる", () => {
    assertSubscriptionOnly({ ANTHROPIC_BASE_URL: "https://api.anthropic.com" });
    for (const url of ["https://proxy.example", "https://api.anthropic.com.example", "x"]) {
      expect(() => assertSubscriptionOnly({ ANTHROPIC_BASE_URL: url })).toThrow("ANTHROPIC_BASE_URL");
    }
  });

  it("APIキーがあれば、呼び出さずに止まる", async () => {
    const run = runner(ok);
    process.env.ANTHROPIC_API_KEY = "x";
    await expect(run(request)).rejects.toMatchObject({ code: "API_KEY_SET" });
    expect(() => call()).toThrow();
  });

  it("失敗の理由を見分ける", async () => {
    const error = (extra: object) => ({ is_error: true, result: "", ...extra });
    for (const [reply, code] of [
      [error({ api_error_status: 429 }), "USAGE_LIMIT"],
      [error({ result: "You've hit your session limit" }), "USAGE_LIMIT"],
      [error({ api_error_status: 401 }), "LOGIN_REQUIRED"],
      [error({ result: "Not logged in · Please run /login" }), "LOGIN_REQUIRED"],
      [error({ api_error_status: 500 }), "CLAUDE_FAILED"],
      ["壊れた返答", "CLAUDE_FAILED"],
      [{ is_error: false, structured_output: { n: "文字" } }, "BAD_ANSWER"],
      [{ is_error: false, result: "文章だけ" }, "BAD_ANSWER"],
    ] as const) {
      await expect(runner(reply)(request)).rejects.toMatchObject({ code });
    }
    await expect(claudeRunner({ model: "x", command: join(dir, "none") })(request)).rejects.toMatchObject({
      code: "CLAUDE_FAILED",
    });
  });

  it("ログインの期限を知らせる", async () => {
    let expiry = 0;
    await runner({ ...ok, credential_expires_at: "2027-12-01T00:00:00Z" }, (at) => (expiry = at))(request);
    expect(expiry).toBe(Date.parse("2027-12-01T00:00:00Z"));
  });
});
