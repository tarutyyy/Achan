import type { ListMemoriesInput, SearchMemoriesInput, SourceRef } from "@agent-chan/shared";
import { HubError } from "../errors.ts";
import { ftsQuery, likePattern, parseQuery, snippet } from "./search.ts";
import { decodeCursor, paginate } from "./util.ts";

type MemoryRow = {
  id: number;
  slug: string;
  title: string;
  body_md: string;
  tags_json: string;
  version: number;
  source_refs_json: string;
  updated_by: string;
  created_at: number;
  updated_at: number;
};

export type Memory = ReturnType<typeof toMemory>;

function toMemory({ id: _, tags_json, source_refs_json, ...rest }: MemoryRow) {
  return {
    ...rest,
    tags: JSON.parse(tags_json) as string[],
    source_refs: JSON.parse(source_refs_json) as SourceRef[],
  };
}

export async function getMemory(db: D1Database, slug: string): Promise<Memory> {
  const row = await db.prepare("SELECT * FROM memories WHERE slug = ?1").bind(slug).first<MemoryRow>();
  if (!row) throw new HubError("NOT_FOUND");
  return toMemory(row);
}

/** 記事をまとめて読む。ないものは含めない。 */
export async function findMemories(db: D1Database, slugs: string[]): Promise<Map<string, Memory>> {
  const { results } = await db
    .prepare("SELECT * FROM memories WHERE slug IN (SELECT value FROM json_each(?1))")
    .bind(JSON.stringify(slugs))
    .all<MemoryRow>();
  return new Map(results.map((row) => [row.slug, toMemory(row)]));
}

/** 本文を含まない見出しの一覧。slug順なので、途中で更新されても漏れない。 */
export async function listMemories(db: D1Database, input: ListMemoriesInput) {
  const after = input.cursor ? decodeCursor(input.cursor).id : "";
  const { results } = await db
    .prepare(
      `SELECT slug, title, tags_json, version, updated_at FROM memories
       WHERE slug > ?1 ORDER BY slug LIMIT ?2`,
    )
    .bind(after, input.limit + 1)
    .all<Pick<MemoryRow, "slug" | "title" | "tags_json" | "version" | "updated_at">>();
  const page = paginate(results, input.limit, (row) => ({ at: 0, id: row.slug }));
  return {
    memories: page.items.map(({ tags_json, ...row }) => ({
      ...row,
      tags: JSON.parse(tags_json) as string[],
    })),
    next_cursor: page.next_cursor,
  };
}

export async function searchMemories(db: D1Database, input: SearchMemoriesInput) {
  const terms = parseQuery(input.query);
  const params: (string | number)[] = [];
  const bind = (value: string | number) => `?${params.push(value)}`;
  const conditions: string[] = [];

  if (terms.fts.length > 0) conditions.push(`memories_fts MATCH ${bind(ftsQuery(terms.fts))}`);
  for (const term of terms.like) {
    const pattern = bind(likePattern(term));
    const columns = ["slug", "title", "body_md", "tags_json"];
    conditions.push(`(${columns.map((c) => `m.${c} LIKE ${pattern} ESCAPE '\\'`).join(" OR ")})`);
  }
  if (input.tag) {
    conditions.push(`EXISTS (SELECT 1 FROM json_each(m.tags_json) WHERE value = ${bind(input.tag)})`);
  }

  const useFts = terms.fts.length > 0;
  const { results } = await db
    .prepare(
      `SELECT m.* FROM memories m ${useFts ? "JOIN memories_fts ON memories_fts.rowid = m.id" : ""}
       WHERE ${conditions.join(" AND ")}
       ORDER BY ${useFts ? "memories_fts.rank," : ""} m.updated_at DESC, m.id LIMIT ${bind(input.limit)}`,
    )
    .bind(...params)
    .all<MemoryRow>();
  return results.map((row) => ({
    slug: row.slug,
    title: row.title,
    snippet: snippet(row.body_md, terms),
    tags: JSON.parse(row.tags_json) as string[],
    version: row.version,
    updated_at: row.updated_at,
  }));
}
