import { PLATFORM_NAMES } from "@agent-chan/shared";
import { CURATOR, type IngestStatus } from "../db/logs.ts";
import { Time } from "./layout.tsx";

/** 記録元が報告するエラーと、オーナーができること。 */
const CAUSES: Record<string, string> = {
  REJECTED: "一部の会話が、決まりに合わず保存できませんでした",
  TRANSCRIPT_FORMAT: "会話ファイルの形式が変わったようです。読み取りの修正が必要です",
  INTERNAL: "想定外の失敗が起きました",
  USAGE_LIMIT: "Claude Proの利用枠を使い切っていました。次の実行でやり直します",
  LOGIN_REQUIRED: "Claude Codeのログインが切れています。claude setup-token でトークンを作り直してください",
  LOGIN_EXPIRES_SOON: "Claude Codeのトークンの期限が30日以内に切れます。claude setup-token で作り直してください",
  BAD_ANSWER: "AIの答えが決まりに合いませんでした。次の実行でやり直します",
  CLAUDE_FAILED: "Claude Codeの実行に失敗しました。次の実行でやり直します",
};

const lastSeen = (status: IngestStatus) => (
  <>
    最後の連絡: <Time at={status.last_seen_at} />
  </>
);

export const IngestAlert = ({ status }: { status: IngestStatus }) => (
  <p class="alert">
    {status.agent_id === CURATOR
      ? "編纂係の確認が必要です。"
      : `${PLATFORM_NAMES[status.platform]}（${status.agent_id}）の記録が止まっているかもしれません。`}
    {status.error_code && `${CAUSES[status.error_code] ?? `エラー: ${status.error_code}`}。`}
    {lastSeen(status)}
  </p>
);

export const IngestList = ({ statuses }: { statuses: IngestStatus[] }) =>
  statuses.length === 0 ? (
    <p class="meta">自動記録: まだ動いていません</p>
  ) : (
    <>
      {statuses.map((status) =>
        status.is_stopped ? (
          <IngestAlert status={status} />
        ) : (
          <p class="meta">
            {status.agent_id === CURATOR ? "編纂係" : `自動記録: ${PLATFORM_NAMES[status.platform]}`} ・ {lastSeen(status)}
          </p>
        ),
      )}
    </>
  );
