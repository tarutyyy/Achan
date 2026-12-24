import type { IngestStatus } from "../db/logs.ts";
import { PLATFORM_NAMES, Time } from "./layout.tsx";

/** 記録元が報告するエラーと、オーナーができること。 */
const CAUSES: Record<string, string> = {
  REJECTED: "一部の会話が、決まりに合わず保存できませんでした",
  TRANSCRIPT_FORMAT: "会話ファイルの形式が変わったようです。読み取りの修正が必要です",
  INTERNAL: "記録の処理で、想定外の失敗が起きました",
};

const lastSeen = (status: IngestStatus) => (
  <>
    最後の連絡: <Time at={status.last_seen_at} />
  </>
);

export const IngestAlert = ({ status }: { status: IngestStatus }) => (
  <p class="alert">
    {PLATFORM_NAMES[status.platform]}（{status.agent_id}）の記録が止まっているかもしれません。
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
            自動記録: {PLATFORM_NAMES[status.platform]} ・ {lastSeen(status)}
          </p>
        ),
      )}
    </>
  );
