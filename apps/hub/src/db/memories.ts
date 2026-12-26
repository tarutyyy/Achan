import type { ListMemoriesInput, SearchMemoriesInput, SourceRef } from "@agent-chan/shared";
import { HubError } from "../errors.ts";
import { ftsQuery, likePattern, parseQuery, type SearchTerms, snippet } from "./search.ts";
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

/** 記事がなければnull。 */
export async function findMemory(db: D1Database, slug: string): Promise<Memory | null> {
  const row = await db.prepare("SELECT * FROM memories WHERE slug = ?1").bind(slug).first<MemoryRow>();
  return row && toMemory(row);
}

export async function getMemory(db: D1Database, slug: string): Promise<Memory> {
  const memory = await findMemory(db, slug);
  if (!memory) throw new HubError("NOT_FOUND");
  return memory;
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
       WHERE slug > ?1 AND (?3 IS NULL OR slug = ?3 OR substr(slug, 1, length(?3) + 1) = ?3 || '/')
       ORDER BY slug LIMIT ?2`,
    )
    .bind(after, input.limit + 1, input.prefix ?? null)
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

/** すべての語を含む記事を探す。なければ、一部の語を含む記事で補う。 */
export async function searchMemories(db: D1Database, input: SearchMemoriesInput) {
  const terms = parseQuery(input.query);
  const all = await findByAllTerms(db, input, terms);
  const isPartial = all.length === 0 && terms.fts.length + terms.like.length > 1;
  const rows = isPartial ? await findBySomeTerms(db, input, terms) : all;
  return {
    memories: rows.map((row) => ({
      slug: row.slug,
      title: row.title,
      snippet: snippet(row.body_md, terms),
      tags: JSON.parse(row.tags_json) as string[],
      version: row.version,
      updated_at: row.updated_at,
    })),
    partial_match: isPartial && rows.length > 0,
  };
}

/** 含む語の多い順に返す。D1のLIKEは長い語を受け付けないため、instrで探す。 */
async function findBySomeTerms(db: D1Database, input: SearchMemoriesInput, terms: SearchTerms) {
  const { results } = await db
    .prepare(
      `SELECT * FROM (
         SELECT m.*, (SELECT count(*) FROM json_each(?1) t WHERE instr(
           lower(m.slug || char(10) || m.title || char(10) || m.body_md || char(10) || m.tags_json),
           lower(t.value)) > 0) AS hits
         FROM memories m
         WHERE ?2 IS NULL OR EXISTS (SELECT 1 FROM json_each(m.tags_json) WHERE value = ?2))
       WHERE hits > 0 ORDER BY hits DESC, updated_at DESC, id LIMIT ?3`,
    )
    .bind(JSON.stringify([...terms.fts, ...terms.like]), input.tag ?? null, input.limit)
    .all<MemoryRow>();
  return results;
}

async function findByAllTerms(db: D1Database, input: SearchMemoriesInput, terms: SearchTerms) {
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
  return results;
}
