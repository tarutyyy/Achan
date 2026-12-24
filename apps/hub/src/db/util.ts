import { HubError } from "../errors.ts";

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** 続きの位置は「並び順の値」と「ID」の組で表す。値が同じ行も取りこぼさない。 */
export type Position = { at: number; id: string };

export const encodeCursor = ({ at, id }: Position): string => `${at}:${id}`;

export function decodeCursor(cursor: string): Position {
  const match = /^(\d{1,15}):(.{1,200})$/.exec(cursor);
  if (!match) throw new HubError("INVALID_CURSOR");
  return { at: Number(match[1]), id: match[2]! };
}

/** limitより1件多く読んだ結果を、返す分と続きの位置に分ける。 */
export function paginate<T>(rows: T[], limit: number, position: (row: T) => Position) {
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return { items, next_cursor: rows.length > limit && last ? encodeCursor(position(last)) : null };
}
