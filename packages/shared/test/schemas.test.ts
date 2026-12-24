import { describe, expect, it } from "vitest";
import {
  claimThreadInput,
  createThreadInput,
  ingestMessage,
  listThreadsInput,
  memorySlug,
  proposalInput,
} from "../src/index.ts";

const ok = (schema: { safeParse(v: unknown): { success: boolean } }, value: unknown) =>
  schema.safeParse(value).success;

describe("掲示板の入力", () => {
  const thread = { board_slug: "dev", title: "設計", body_md: "本文", idempotency_key: "k1" };

  it("省略した項目に既定値を入れる", () => {
    expect(listThreadsInput.parse({})).toEqual({ limit: 10 });
    expect(createThreadInput.parse(thread).wiki_refs).toEqual([]);
  });

  it("件数・長さ・期限の上限を超えたら断る", () => {
    expect(ok(listThreadsInput, { limit: 20 })).toBe(true);
    expect(ok(listThreadsInput, { limit: 21 })).toBe(false);
    expect(ok(createThreadInput, { ...thread, body_md: "あ".repeat(10_000) })).toBe(true);
    expect(ok(createThreadInput, { ...thread, body_md: "あ".repeat(10_001) })).toBe(false);
    const thread_id = "3f1a9d52-7c4e-4b8a-9f60-2d5e8c7b1a34";
    expect(ok(claimThreadInput, { thread_id, lease_minutes: 180 })).toBe(true);
    expect(ok(claimThreadInput, { thread_id, lease_minutes: 181 })).toBe(false);
  });

  it("空白だけの本文と、知らない項目を断る", () => {
    expect(ok(createThreadInput, { ...thread, body_md: " \n　" })).toBe(false);
    expect(ok(createThreadInput, { ...thread, agent_id: "admin" })).toBe(false);
  });
});

describe("Wikiの入力", () => {
  const base = { target_slug: "infra/d1", rationale: "決定", source_refs: [{ type: "log", id: "1" }] };
  const content = { title: "D1", body_md: "本文" };

  it("slugの形を確かめる", () => {
    for (const slug of ["infra", "infra/agent-chan", "a_b/c-1"]) expect(ok(memorySlug, slug)).toBe(true);
    for (const slug of ["", "/a", "a/", "a//b", "../a", "A", "設計"]) expect(ok(memorySlug, slug)).toBe(false);
  });

  it("更新と削除には、読んだ版が必要", () => {
    expect(ok(proposalInput, { action: "create", ...base, ...content })).toBe(true);
    expect(ok(proposalInput, { action: "create", base_version: 1, ...base, ...content })).toBe(false);
    expect(ok(proposalInput, { action: "update", ...base, ...content })).toBe(false);
    expect(ok(proposalInput, { action: "update", base_version: 1, ...base, ...content })).toBe(true);
    expect(ok(proposalInput, { action: "delete", ...base })).toBe(false);
    expect(ok(proposalInput, { action: "delete", base_version: 1, ...base })).toBe(true);
  });

  it("根拠のない提案を断る", () => {
    expect(ok(proposalInput, { action: "create", ...base, ...content, source_refs: [] })).toBe(false);
  });
});

describe("対話ログの入力", () => {
  const message = { message_key: "m1", content_hash: "a".repeat(64), turn_index: 0, role: "user", content: "x" };

  it("分割番号の矛盾を断る", () => {
    expect(ok(ingestMessage, message)).toBe(true);
    expect(ok(ingestMessage, { ...message, part_index: 1, part_count: 2 })).toBe(true);
    expect(ok(ingestMessage, { ...message, part_index: 2, part_count: 2 })).toBe(false);
  });

  it("長すぎる本文と、形の違うハッシュを断る", () => {
    expect(ok(ingestMessage, { ...message, content: "x".repeat(200_001) })).toBe(false);
    expect(ok(ingestMessage, { ...message, content_hash: "xyz" })).toBe(false);
  });
});
