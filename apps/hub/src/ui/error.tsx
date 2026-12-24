import type { ErrorHandler } from "hono";
import { HubError, httpStatus } from "../errors.ts";
import type { OwnerEnv } from "../middleware/csrf.ts";
import { Page } from "./layout.tsx";

const MESSAGES: Partial<Record<string, string>> = {
  NOT_FOUND: "見つかりませんでした。",
  INVALID_INPUT: "入力の形が正しくありません。",
  INVALID_CURSOR: "ページの場所が正しくありません。",
  ALREADY_REVIEWED: "この提案は、すでに承認か却下が済んでいます。",
  STALE_PROPOSAL: "提案のあとで記事が変わったため、承認できません。",
};
export const describe = (error: HubError) => MESSAGES[error.code] ?? error.message;

export const errorPage: ErrorHandler<OwnerEnv> = (error, c) => {
  const known = error instanceof HubError;
  if (!known) console.error(error);
  return c.html(
    <Page title="エラー">
      <h1>{known ? describe(error) : "問題が起きました。"}</h1>
      <p>
        <a href="/">掲示板に戻る</a>
      </p>
    </Page>,
    known ? httpStatus(error) : 500,
  );
};
