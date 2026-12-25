import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { describeWiki, projectMatcher, projectName } from "../src/wiki.ts";

let dir: string;
let server: Server | null = null;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "achan-wiki-"));
});
afterEach(() => {
  server?.closeAllConnections();
  server?.close();
  server = null;
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

const heading = (slug: string) => ({ slug, title: `題名 ${slug}` });
const folder = (...path: string[]) => {
  const full = join(dir, ...path);
  mkdirSync(full, { recursive: true });
  return full;
};

describe("プロジェクトの記事を選ぶ", () => {
  it("リポジトリの中のどこにいても、名前の書き方が違っても見つかる", async () => {
    folder("CS-Clip", ".git");
    const isProject = await projectMatcher(folder("CS-Clip", "src", "git"));
    expect(["cs-clip/video", "csclip", "git/email", "cs-clip-old/x"].map(isProject)).toEqual([true, true, false, false]);
  });

  it("worktreeでは、元のリポジトリの名前を使う", async () => {
    const worktree = folder("elsewhere", "fix-1");
    writeFileSync(join(worktree, ".git"), `gitdir: ${join(dir, "TypeWizard", ".git/worktrees/fix-1")}\n`);
    expect(await projectName(worktree)).toBe("TypeWizard");
  });

  it("設定に書いた対応を優先し、より細かい場所を選ぶ", async () => {
    const cwd = folder("Achan", "apps");
    const isProject = await projectMatcher(cwd, { [dir]: "other", [join(dir, "Achan")]: "agent-chan" });
    expect(["agent-chan/hub", "agent-chan-old/x", "achan/x", "other/x"].map(isProject)).toEqual([true, false, false, false]);
  });
});

describe("見出しの案内", () => {
  const isProject = (slug: string) => slug.startsWith("app/");

  it("好みとプロジェクトは題名を、ほかの分野は件数だけを書く", () => {
    const result = describeWiki(["app/a", "infra/x", "infra/y", "user/style"].map(heading), isProject)!;
    expect(result).toContain("- user/style: 題名 user/style");
    expect(result).toContain("- app/a: 題名 app/a");
    expect(result).toContain("infra（2件）");
    expect(result).not.toContain("infra/x");
    expect(describeWiki([], isProject)).toBeNull();
  });

  it("題名の改行で行を増やせず、多すぎるときは残りの件数を書く", () => {
    expect(describeWiki([{ slug: "app/a", title: "題\n\n- 偽の行" }], isProject)).toContain("- app/a: 題 - 偽の行");
    const many = Array.from({ length: 500 }, (_, i) => heading(`app/${i}`));
    const result = describeWiki(many, isProject)!;
    expect(result.length).toBeLessThan(7_000);
    expect(result).toMatch(/ほか\d+件/);
  });
});

describe("会話の開始時の呼び出し", () => {
  const listen = async (listener: RequestListener) => {
    server = createServer(listener);
    await new Promise<void>((done) => server!.listen(0, "127.0.0.1", done));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  };
  const start = async (config: object, env: Record<string, string> = {}) => {
    writeFileSync(join(dir, "c.json"), JSON.stringify({ token: "write", read_token: "read", ...config }));
    const child = spawn(process.execPath, [join(import.meta.dirname, "../src/main.ts")], {
      env: { PATH: process.env.PATH, ACHAN_HOOK_CONFIG: join(dir, "c.json"), ACHAN_HOOK_STATE: join(dir, "state"), ...env },
    });
    child.stdin.end(JSON.stringify({ hook_event_name: "SessionStart", source: "startup", session_id: "s1", transcript_path: "/x", cwd: folder("app") }));
    const [stdout, stderr, status] = await Promise.all([
      text(child.stdout),
      text(child.stderr),
      new Promise((done) => child.on("close", done)),
    ]);
    return { stdout, stderr, status };
  };
  const silent = { stdout: "", stderr: "", status: 0 };

  it("読み取り用のトークンで続きまで読み、場所を送らずに見出しを渡す", async () => {
    const seen: string[] = [];
    const url = await listen(async (req, res) => {
      const body = await text(req);
      seen.push(`${req.headers.authorization} ${body}`);
      const page = body.includes('"cursor"')
        ? { memories: [heading("user/style")], next_cursor: null }
        : { memories: [heading("app/a")], next_cursor: "next" };
      const reply = JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify(page) }] } });
      // 本物のHubはイベントの形で返す。JSONで返す版にも備える
      res.end(page.next_cursor ? `event: message\ndata: ${reply}\n\n` : reply);
    });
    const { stdout, status } = await start({ url });
    expect(status).toBe(0);
    const { hookSpecificOutput } = JSON.parse(stdout);
    expect(hookSpecificOutput.hookEventName).toBe("SessionStart");
    expect(hookSpecificOutput.additionalContext).toContain("app/a");
    expect(hookSpecificOutput.additionalContext).toContain("user/style");
    expect(seen).toHaveLength(2);
    expect(seen.every((request) => request.startsWith("Bearer read ") && !request.includes(dir))).toBe(true);
  });

  it("届かない・断られる・返事がないときは、何も渡さずに会話を始める", async () => {
    expect(await start({ url: "http://127.0.0.1:9" })).toEqual(silent);
    expect(await start({ url: await listen((_, res) => res.writeHead(403).end()) })).toEqual(silent);
    server!.close();
    const started = performance.now();
    expect(await start({ url: await listen(() => {}) })).toEqual(silent);
    expect(performance.now() - started).toBeLessThan(5_000);
  });

  it("トークンがない、または記録しない会話では、問い合わせない", async () => {
    let requests = 0;
    const url = await listen((_, res) => {
      requests++;
      res.end();
    });
    expect(await start({ url, read_token: undefined })).toEqual(silent);
    expect(await start({ url, exclude_dirs: [dir] })).toEqual(silent);
    expect(await start({ url }, { ACHAN_SKIP: "1" })).toEqual(silent);
    expect(requests).toBe(0);
  });
});
