import { describe, expect, it } from "vitest";
import { units } from "../scripts/units.ts";
import { CuratorError } from "../src/hub.ts";
import { runAndReport } from "../src/report.ts";

const DAY = 24 * 60 * 60_000;
const fakeHub = () => {
  const beats: (string | undefined)[] = [];
  return { beats, heartbeat: async (code?: string) => void beats.push(code) };
};

describe("結果の報告", () => {
  it("成功と、失敗の理由を知らせる", async () => {
    const hub = fakeHub();
    expect(await runAndReport(hub, async () => 1, () => null)).toBe(1);
    await expect(
      runAndReport(hub, () => Promise.reject(new CuratorError("USAGE_LIMIT")), () => null),
    ).rejects.toThrow("USAGE_LIMIT");
    await expect(runAndReport(hub, () => Promise.reject(new Error("秘密を含む内容")), () => null)).rejects.toThrow();
    expect(hub.beats).toEqual([undefined, "USAGE_LIMIT", "INTERNAL"]);
  });

  it("報告に失敗しても、元の失敗を伝える", async () => {
    const heartbeat = () => Promise.reject(new Error("報告の失敗"));
    await expect(runAndReport({ heartbeat }, () => Promise.reject(new Error("元の失敗")), () => null)).rejects.toThrow("元の失敗");
  });

  it("ログインの期限が30日以内になったら知らせる", async () => {
    const hub = fakeHub();
    await runAndReport(hub, async () => 1, () => Date.now() + 29 * DAY);
    await runAndReport(hub, async () => 1, () => Date.now() + 31 * DAY);
    expect(hub.beats).toEqual(["LOGIN_EXPIRES_SOON", undefined]);
  });
});

it("1日1回の設定には、トークンを書かない", () => {
  const files = units({ node: "/usr/bin/node", script: "/r e/main.ts", claudeDir: "/c", envFile: "/e/curator.env" });
  expect(files["agent-chan-curator.service"]).toContain('ExecStart="/usr/bin/node" "/r e/main.ts"');
  expect(files["agent-chan-curator.service"]).toContain("EnvironmentFile=-/e/curator.env");
  expect(files["agent-chan-curator.timer"]).toContain("Persistent=true");
});
