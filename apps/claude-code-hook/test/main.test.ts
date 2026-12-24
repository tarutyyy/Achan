import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Sessions } from "../src/state.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "achan-hook-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));

const run = (input: string, env: Record<string, string> = {}, config: object | null = {}) => {
  // 使われていない番地に向け、届かない状態で試す
  if (config) writeFileSync(join(dir, "c.json"), JSON.stringify({ url: "http://127.0.0.1:9", token: "t", ...config }));
  const started = performance.now();
  const result = spawnSync(process.execPath, [join(import.meta.dirname, "../src/main.ts")], {
    input,
    encoding: "utf8",
    env: { PATH: process.env.PATH, ACHAN_HOOK_CONFIG: join(dir, "c.json"), ACHAN_HOOK_STATE: join(dir, "state"), ...env },
  });
  return { ...result, ms: performance.now() - started };
};
const event = (extra: object = {}) =>
  JSON.stringify({ session_id: "s1", transcript_path: join(dir, "s1.jsonl"), cwd: "/work/app", ...extra });
const saved = () => new Sessions(join(dir, "state")).get("s1");

describe("Claude Codeからの呼び出し", () => {
  it("相手に届かなくても、何も出力せず、送信を待たずに0で終わる", async () => {
    const result = run(event());
    expect(result).toMatchObject({ status: 0, stdout: "", stderr: "" });
    expect(result.ms).toBeLessThan(1_400);
    expect(await saved()).toMatchObject({ excluded: false });
  });

  it("壊れた入力や、設定がないときも0で終わる", () => {
    for (const result of [run("{壊れた"), run("{}"), run(event({ session_id: "../../x" })), run(event(), {}, null)]) {
      expect(result).toMatchObject({ status: 0, stdout: "", stderr: "" });
    }
    expect(existsSync(join(dir, "x.json"))).toBe(false);
    expect(readdirSync(dir)).toContain("c.json");
  });

  it("指定した場所や、ACHAN_SKIP=1の会話は記録しない", async () => {
    run(event(), {}, { exclude_dirs: ["/work"] });
    expect((await saved())!.excluded).toBe(true);
    rmSync(join(dir, "state"), { recursive: true, force: true, maxRetries: 5 });
    run(event(), {}, { exclude_dirs: ["/work/ap"] });
    expect((await saved())!.excluded).toBe(false);
    run(event(), { ACHAN_SKIP: "1" });
    expect((await saved())!.excluded).toBe(true);
  });
});
