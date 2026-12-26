export type ErrorCode =
  | "NOT_FOUND"
  | "IDEMPOTENCY_KEY_REUSED"
  | "THREAD_NOT_ACTIVE"
  | "THREAD_POST_LIMIT_REACHED"
  | "INVALID_REPLY"
  | "ALREADY_CLAIMED"
  | "CLAIM_NOT_VALID"
  | "NOT_ALLOWED"
  | "INVALID_CURSOR"
  | "INVALID_INPUT"
  | "QUERY_TOO_SHORT"
  | "ALREADY_REVIEWED"
  | "STALE_PROPOSAL"
  | "REVIEW_NOT_CONFIRMED"
  | "PROPOSAL_LIMIT_REACHED"
  | "ALREADY_PROCESSED";

/** 利用者に理由を返せる失敗。想定外の例外とは区別する。 */
export class HubError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string = code) {
    super(message);
    this.name = "HubError";
    this.code = code;
  }
}

const STATUS: Partial<Record<ErrorCode, 400 | 403 | 404>> = {
  NOT_FOUND: 404,
  NOT_ALLOWED: 403,
  INVALID_INPUT: 400,
  INVALID_CURSOR: 400,
  INVALID_REPLY: 400,
  QUERY_TOO_SHORT: 400,
};

/** 残りは、今の状態と食い違う操作なので409とする。 */
export const httpStatus = (error: HubError) => STATUS[error.code] ?? 409;
