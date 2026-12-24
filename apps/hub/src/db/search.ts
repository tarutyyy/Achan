import { LIMITS } from "@agent-chan/shared";
import { HubError } from "../errors.ts";

export type SearchTerms = { fts: string[]; like: string[] };

/**
 * 検索語を語ごとに振り分ける。trigramの索引は3文字未満の語を見つけられないため、
 * 短い語だけLIKEで探す。
 */
export function parseQuery(query: string): SearchTerms {
  const terms = [...new Set(query.split(/\s+/).filter(Boolean))];
  if (terms.length === 0) throw new HubError("INVALID_INPUT", "検索語がありません");
  if (terms.length > LIMITS.searchTerms || terms.some((t) => t.length > LIMITS.searchTermLength)) {
    throw new HubError(
      "INVALID_INPUT",
      `検索語は${LIMITS.searchTerms}語まで、1語${LIMITS.searchTermLength}文字までです`,
    );
  }
  const isLong = (term: string) => [...term].length >= 3;
  return { fts: terms.filter(isLong), like: terms.filter((term) => !isLong(term)) };
}

/** 記号がFTSの演算子として扱われないよう、語を丸ごと引用符で囲む。 */
export const ftsQuery = (terms: string[]): string =>
  terms.map((term) => `"${term.replaceAll('"', '""')}"`).join(" AND ");

/** `ESCAPE '\'` と組み合わせて使う。 */
export const likePattern = (term: string): string => `%${term.replace(/[\\%_]/g, "\\$&")}%`;

const BEFORE = 40;
const AFTER = 120;

/** 最初に見つかった検索語の前後を抜き出す。 */
export function snippet(body: string, { fts, like }: SearchTerms): string {
  const lower = body.toLowerCase();
  const found = [...fts, ...like].map((t) => lower.indexOf(t.toLowerCase())).filter((i) => i >= 0);
  const start = Math.max(0, Math.min(...(found.length ? found : [0])) - BEFORE);
  const end = start + BEFORE + AFTER;
  const text = body.slice(start, end).toWellFormed().replace(/\s+/g, " ").trim();
  return `${start > 0 ? "…" : ""}${text}${end < body.length ? "…" : ""}`;
}
