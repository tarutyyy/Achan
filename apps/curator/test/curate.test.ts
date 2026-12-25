import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type CurationResultInput, curationResultInput } from "@agent-chan/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { curate, type CurateOptions } from "../src/curate.ts";
import { type Article, CuratorError, type Log, type Pending, type Thread } from "../src/hub.ts";
import { log, pending, thread } from "./fixtures.ts";
import { fakeRunner } from "./runner.ts";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "achan-curator-"));
});
afterEach(() => rm(dir, { recursive: true }));

const article: Article = { slug: "infra/d1", title: "D1", tags: ["d1"], version: 3, body_md: "# D1\n\n- 上限は100個" };

/** 届いた結果を覚え、処理済みの材料を次から返さない、偽物のHub。 */
function fakeHub(logs: Log[], threads: Thread[] = [], articles = [article], waiting: Pending[] = []) {
  const submitted: CurationResultInput[] = [];
  const done = () => new Set(submitted.flatMap((s) => [...s.processed_log_ids, ...s.processed_thread_ids]));
  const hub: CurateOptions["hub"] = {
    unprocessedLogs: async () => logs.filter((l) => !done().has(l.id)),
    uncuratedThreads: async () => threads.filter((t) => !done().has(t.id)),
    headings: async () => articles,
    article: async (slug) => articles.find((a) => a.slug === slug)!,
    pending: async () => waiting,
    submit: async (result) => {
      submitted.push(curationResultInput.parse(result));
      return { proposal_ids: [] };
    },
  };
  return { hub, submitted };
}
const targets = (...slugs: string[]) => ({ targets: slugs.map((slug) => ({ slug, reason: "理由" })) });
const draft = (slug: string, extra: object = {}) => ({
  slug, title: "D1", body_md: "# D1\n\n- 上限は100個\n- 追記", tags: ["d1"], rationale: "追記した", refs: ["L1"], ...extra,
});
const run = (hub: CurateOptions["hub"], runner: CurateOptions["runner"], extra: object = {}) =>
  curate({ hub, runner, archiveDir: join(dir, "archive"), ...extra });

describe("編纂", () => {
  it("記事の全文と材料から更新案を作り、処理済みの記録と一緒に渡す", async () => {
    const { hub, submitted } = fakeHub([log(1, "追記の話"), log(2, "続き")], [thread(1, ["相談"])]);
    const { runner, calls } = fakeRunner(
      targets("infra/d1", "infra/new"),
      { proposals: [draft("infra/d1"), draft("infra/new", { refs: ["L2", "T1", "T1"] })] },
    );
    await run(hub, runner);
    expect(calls[1]!.input).toContain("上限は100個");
    expect(submitted).toHaveLength(1);
    expect(submitted[0]).toMatchObject({
      proposals: [
        { action: "update", target_slug: "infra/d1", base_version: 3, source_refs: [{ type: "log", id: log(1, "").id }] },
        {
          action: "create",
          target_slug: "infra/new",
          source_refs: [{ type: "log", id: log(2, "").id }, { type: "thread", id: thread(1, []).id }],
        },
      ],
      processed_log_ids: [log(1, "").id, log(2, "").id],
      processed_thread_ids: [thread(1, []).id],
    });
    expect(await readdir(join(dir, "archive"))).toEqual(["2026-12-24.jsonl"]);
  });

  it("承認待ちの案があれば、その知識も渡して1つの案にまとめ、自分の古い案だけを置き換える", async () => {
    const waiting = [
      pending(1, "infra/d1"),
      pending(2, "infra/d1"),
      pending(3, "infra/d1", { is_mine: false }),
      pending(4, "infra/other"),
    ];
    const { hub, submitted } = fakeHub([log(1, "追記の話")], [], [article], waiting);
    const { runner, calls } = fakeRunner(targets("infra/d1"), { proposals: [draft("infra/d1")] });
    await run(hub, runner);
    for (const n of [1, 2, 3]) expect(calls[1]!.input).toContain(`案${n}の知識`);
    expect(calls[1]!.input).not.toContain("案4の知識");
    expect(submitted[0]!.replaced_proposal_ids).toEqual([waiting[0]!.id, waiting[1]!.id]);
    expect(submitted[0]!.proposals).toHaveLength(1);
    expect(submitted[0]!.proposals[0]!.source_refs.map((ref) => ref.id)).toEqual([1, 91, 92].map((n) => log(n, "").id));
  });

  it("承認待ちの案から変わらないときや、答えに含まれないときは、古い案を残す", async () => {
    const waiting = [pending(1, "infra/new")];
    for (const proposals of [[draft("infra/new", { title: "案1", body_md: "案1の知識" })], []]) {
      const { hub, submitted } = fakeHub([log(1, "x")], [], [article], waiting);
      await run(hub, fakeRunner(targets("infra/new"), { proposals }).runner);
      expect(submitted).toMatchObject([{ proposals: [], replaced_proposal_ids: [] }]);
    }
  });

  it("残す知識がなければ推論は1回で終え、処理済みにする", async () => {
    const { hub, submitted } = fakeHub([log(1, "雑談")]);
    const { runner, calls } = fakeRunner(targets());
    await run(hub, runner);
    expect(calls).toHaveLength(1);
    expect(submitted).toMatchObject([{ proposals: [], processed_log_ids: [log(1, "").id] }]);
  });

  it("途中で失敗したら処理済みにしない", async () => {
    for (const answers of [[new CuratorError("USAGE_LIMIT")], [targets("infra/d1"), new CuratorError("CLAUDE_FAILED")]]) {
      const { hub, submitted } = fakeHub([log(1, "x")]);
      await expect(run(hub, fakeRunner(...answers).runner)).rejects.toThrow();
      expect(submitted).toEqual([]);
    }
  });

  it("材料が残っていれば繰り返すが、1回の起動で3回まで", async () => {
    const { hub, submitted } = fakeHub([1, 2, 3, 4, 5].map((n) => log(n, "あ".repeat(90_000))));
    hub.unprocessedLogs = ((all) => async () => (await all()).slice(0, 1))(hub.unprocessedLogs);
    const { runner } = fakeRunner(targets(), targets(), targets(), targets());
    expect(await run(hub, runner)).toHaveLength(3);
    expect(submitted.flatMap((s) => s.processed_log_ids)).toHaveLength(3);
  });

  it("予行では、退避も登録もしない", async () => {
    const { hub, submitted } = fakeHub([log(1, "x")]);
    const { runner } = fakeRunner(targets("infra/d1"), { proposals: [draft("infra/d1")] });
    const rounds = await run(hub, runner, { dryRun: true });
    expect(rounds).toMatchObject([{ logs: 1, proposals: [{ target_slug: "infra/d1" }] }]);
    expect(submitted).toEqual([]);
    expect(await readdir(dir)).toEqual([]);
  });

  it("選んでいない記事、存在しない根拠、根拠なしは認めず、聞き直す", async () => {
    for (const bad of [draft("infra/other"), draft("infra/d1", { refs: ["L9"] }), draft("infra/d1", { refs: [] })]) {
      const { hub, submitted } = fakeHub([log(1, "x")]);
      const { runner, calls } = fakeRunner(targets("infra/d1"), { proposals: [bad] }, { proposals: [draft("infra/d1")] });
      await run(hub, runner);
      expect(calls).toHaveLength(3);
      expect(submitted[0]!.proposals).toHaveLength(1);
    }
  });

  it("変わっていない案は出さず、鍵のような文字は伏せる", async () => {
    const { hub, submitted } = fakeHub([log(1, "x")]);
    const { runner } = fakeRunner(targets("infra/d1", "infra/new"), {
      proposals: [draft("infra/d1", { body_md: article.body_md }), draft("infra/new", { title: "password=hunter2hunter2", body_md: "password=hunter2hunter2" })],
    });
    await run(hub, runner);
    expect(submitted[0]!.proposals.map((p) => p.target_slug)).toEqual(["infra/new"]);
    expect(JSON.stringify(submitted)).not.toContain("hunter2");
  });
});
