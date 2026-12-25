import { describe, expect, it } from "vitest";
import { CuratorError } from "../src/hub.ts";
import { buildMaterial } from "../src/material.ts";
import { selectTargets } from "../src/select.ts";
import { log, pending } from "./fixtures.ts";
import { fakeRunner } from "./runner.ts";

const headings = [{ slug: "infra/d1", title: "D1", tags: ["d1"], version: 3 }];
const material = buildMaterial([log(1, "D1の変数は100個まで")], []);
const target = (slug: string) => ({ slug, reason: "理由" });

describe("更新する記事の選択", () => {
  it("一覧と材料を渡し、既存の記事には今の版を付ける", async () => {
    const { runner, calls } = fakeRunner({ targets: [target("infra/d1"), target("infra/new")] });
    expect(await selectTargets(runner, headings, [], material)).toEqual([
      { ...target("infra/d1"), version: 3 },
      { ...target("infra/new"), version: null },
    ]);
    expect(calls[0]!.input).toContain('"slug":"infra/d1"');
    expect(calls[0]!.input).toContain("D1の変数は100個まで");
  });

  it("承認待ちの案も一覧に載せ、まだない記事は新しい記事として選べる", async () => {
    const { runner, calls } = fakeRunner({ targets: [target("infra/new"), target("infra/d1")] });
    const waiting = [pending(1, "infra/new"), pending(2, "infra/d1")];
    const found = await selectTargets(runner, headings, waiting, material);
    expect(found.map((t) => t.version)).toEqual([null, 3]);
    const { input } = calls[0]!;
    expect(input).toMatch(/"infra\/new".*新しい記事の案が承認待ち/);
    expect(input).toMatch(/"infra\/d1".*更新の案が承認待ち/);
    expect(input.match(/"slug":"infra\/d1"/g)).toHaveLength(1);
  });

  it("重複、決まりに合わない名前、多すぎる分は捨てる", async () => {
    const { runner } = fakeRunner({
      targets: ["infra/a", "infra/a", "日本語", "../x", ...[1, 2, 3, 4, 5].map((n) => `t/${n}`)].map(target),
    });
    const slugs = (await selectTargets(runner, headings, [], material)).map((t) => t.slug);
    expect(slugs).toEqual(["infra/a", "t/1", "t/2", "t/3", "t/4"]);
  });

  it("答えの形が違えば1回だけ聞き直し、ほかの失敗ではすぐやめる", async () => {
    const retried = fakeRunner({ targets: "x" }, { targets: [] });
    expect(await selectTargets(retried.runner, headings, [], material)).toEqual([]);
    expect(retried.calls[1]!.input).toContain("前回の答えの誤り");

    const twice = fakeRunner({}, {});
    await expect(selectTargets(twice.runner, headings, [], material)).rejects.toMatchObject({ code: "BAD_ANSWER" });

    const limited = fakeRunner(new CuratorError("USAGE_LIMIT"));
    await expect(selectTargets(limited.runner, headings, [], material)).rejects.toMatchObject({ code: "USAGE_LIMIT" });
    expect(limited.calls).toHaveLength(1);
  });
});
