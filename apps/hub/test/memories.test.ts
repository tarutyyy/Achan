import { listMemoriesInput, type SearchMemoriesInput, searchMemoriesInput } from "@agent-chan/shared";
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { getMemory, listMemories, searchMemories } from "../src/db/memories.ts";
import { NOW } from "./helpers.ts";

const add = (slug: string, title: string, body: string, tags: string[] = []) =>
  env.DB.prepare(
    `INSERT INTO memories (slug, title, body_md, tags_json, version, updated_by, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, 1, 'curator', ?5, ?5)`,
  )
    .bind(slug, title, body, JSON.stringify(tags), NOW)
    .run();
const search = (query: string, input: Partial<SearchMemoriesInput> = {}) =>
  searchMemories(env.DB, searchMemoriesInput.parse({ query, ...input })).then((result) => result.memories);
const slugs = async (query: string, input: Partial<SearchMemoriesInput> = {}) =>
  (await search(query, input)).map((m) => m.slug).toSorted();

const seed = async () => {
  await add("infra/d1", "D1 の設計", "データベースは原子的に更新する。上限は50%まで。", ["infra", "設計"]);
  await add("dev/review", "レビューの進め方", 'コードは "小さく" 分ける。a_b を使う。', ["dev"]);
  await add("infra/agent-chan", "置き場所", "Cloudflare Workersで動かす。C:\\temp は使わない。", ["infra"]);
};

describe("Wikiの検索", () => {
  it("長い語・短い語・その組み合わせで見つかる", async () => {
    await seed();
    expect(await slugs("データベース")).toEqual(["infra/d1"]);
    expect(await slugs("設計")).toEqual(["infra/d1"]);
    expect(await slugs("D1 設計")).toEqual(["infra/d1"]);
    expect(await slugs("d1　データベース")).toEqual(["infra/d1"]);
    expect(await slugs("cloudflare")).toEqual(["infra/agent-chan"]);
  });

  it("すべての語を含む記事がなければ、一部の語を含む記事を、多く含む順に返す", async () => {
    await seed();
    const find = (query: string, tag?: string) =>
      searchMemories(env.DB, searchMemoriesInput.parse({ query, ...(tag && { tag }) }));
    const some = await find("CLOUDFLARE データベース 原子的 存在しない語");
    expect(some.memories.map((m) => m.slug)).toEqual(["infra/d1", "infra/agent-chan"]);
    expect(some.partial_match).toBe(true);
    expect((await find("データベース レビュー", "dev")).memories.map((m) => m.slug)).toEqual(["dev/review"]);
    expect(await find(`${"長".repeat(100)} 100%`)).toEqual({ memories: [], partial_match: false });
    expect((await find("D1 設計")).partial_match).toBe(false);
  });

  it("記号を、検索の命令ではなく文字として扱う", async () => {
    await seed();
    expect(await slugs("infra/agent-chan")).toEqual(["infra/agent-chan"]);
    expect(await slugs('"小さく"')).toEqual(["dev/review"]);
    expect(await slugs('"')).toHaveLength(3); // tagsの引用符に当たる
    expect(await slugs("%")).toEqual(["infra/d1"]);
    expect(await slugs("_")).toEqual(["dev/review"]);
    expect(await slugs("\\")).toEqual(["infra/agent-chan"]);
    expect(await slugs("NOT OR* (")).toEqual([]);
  });

  it("タグで絞り込み、件数の上限を守る", async () => {
    await seed();
    expect(await slugs("使", { tag: "infra" })).toEqual(["infra/agent-chan"]);
    expect(await search("a", { limit: 1 })).toHaveLength(1);
  });

  it("本文全体ではなく、見つかった場所の前後だけを返す", async () => {
    await add("long", "長い記事", `${"前".repeat(500)}目印の言葉${"後".repeat(500)}`);
    const [hit] = await search("目印の言葉");
    expect(hit?.snippet).toContain("目印の言葉");
    expect(hit?.snippet.length).toBeLessThan(170);
    expect(hit).not.toHaveProperty("body_md");
  });

  it("更新と削除が、検索にもすぐ反映される", async () => {
    await seed();
    await env.DB.prepare("UPDATE memories SET body_md = '書き直した内容' WHERE slug = 'infra/d1'").run();
    expect(await slugs("データベース")).toEqual([]);
    expect(await slugs("書き直した")).toEqual(["infra/d1"]);
    await env.DB.prepare("DELETE FROM memories WHERE slug = 'infra/d1'").run();
    expect(await slugs("書き直した")).toEqual([]);
  });

  it("語が多すぎる・長すぎる検索を断る", async () => {
    const invalid = { code: "INVALID_INPUT" };
    await expect(search("a b c d e f g h i")).rejects.toMatchObject(invalid);
    await expect(search("x".repeat(101))).rejects.toMatchObject(invalid);
  });
});

describe("Wikiの閲覧", () => {
  it("全文と版を返し、なければNOT_FOUND", async () => {
    await seed();
    expect(await getMemory(env.DB, "infra/d1")).toMatchObject({ version: 1, tags: ["infra", "設計"], source_refs: [] });
    await expect(getMemory(env.DB, "nothing")).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("見出しの一覧を、続きまで漏れなく読める", async () => {
    await seed();
    const first = await listMemories(env.DB, listMemoriesInput.parse({ limit: 2 }));
    const second = await listMemories(env.DB, listMemoriesInput.parse({ limit: 2, cursor: first.next_cursor }));
    expect([...first.memories, ...second.memories].map((m) => m.slug)).toEqual([
      "dev/review",
      "infra/agent-chan",
      "infra/d1",
    ]);
    expect(second.next_cursor).toBeNull();
    expect(first.memories[0]).not.toHaveProperty("body_md");
  });
});
