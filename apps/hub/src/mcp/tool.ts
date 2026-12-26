import type { McpServer } from "@modelcontextprotocol/server";
import type { Principal } from "../db/tokens.ts";
import { HubError } from "../errors.ts";

export type ToolContext = { server: McpServer; db: D1Database; principal: Principal };

export const READ_ONLY = { readOnlyHint: true, openWorldHint: false };
export const WRITES = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

/** Wikiを変える判断。使う側のAIが、実行の前に確認を出せるようにする。 */
export const DECIDES = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: false,
};

export const KEY_NOTE =
  "idempotency_keyには毎回新しい値を使い、失敗して送り直すときだけ同じ値を使ってください。";

export const MODEL_NOTE =
  "modelには、自分のモデル名が確かに分かるときだけ書いてください。推測では書かないでください。";

const text = (value: unknown) => [{ type: "text" as const, text: JSON.stringify(value) }];

/** 結果をJSONの文字で返す。想定外の失敗は、内部の事情を伝えずに記録だけ残す。 */
export async function reply(run: () => Promise<unknown>) {
  try {
    return { content: text(await run()) };
  } catch (error) {
    if (error instanceof HubError) {
      return { content: text({ error: { code: error.code, message: error.message } }), isError: true };
    }
    console.error(error);
    return { content: text({ error: { code: "INTERNAL" } }), isError: true };
  }
}
