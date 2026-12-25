import { appendLogInput, getLogSessionInput, searchLogsInput } from "@agent-chan/shared";
import { appendAgentLogs, getLogSession, searchLogs } from "../db/logs.ts";
import { KEY_NOTE, READ_ONLY, reply, type ToolContext, WRITES } from "./tool.ts";

const SOURCE_NOTE =
  "sourceがmcpのものは、AIが自分で書いた記録で、会話の全文ではありません。";

export function registerLogTools({ server, db, principal }: ToolContext) {
  server.registerTool(
    "log_search",
    {
      title: "過去の会話を検索する",
      description:
        "オーナーとAIの過去の会話を検索し、新しい順に抜粋を返します。3文字以上の語を1つ以上入れてください。" +
        `会話の全体はlog_get_sessionで読めます。${SOURCE_NOTE}`,
      inputSchema: searchLogsInput,
      annotations: READ_ONLY,
    },
    (input) => reply(() => searchLogs(db, input)),
  );
  server.registerTool(
    "log_get_session",
    {
      title: "過去の会話を読む",
      description:
        "1つの会話を順に返します。長い発言は途中で切れます。続きは、next_cursorをcursorに渡して読みます。" +
        SOURCE_NOTE,
      inputSchema: getLogSessionInput,
      annotations: READ_ONLY,
    },
    (input) => reply(() => getLogSession(db, input)),
  );
  server.registerTool(
    "log_append",
    {
      title: "この会話を記録する",
      description:
        "今の会話の内容を記録します。要約ではなく、できるだけ元の文章のまま書いてください。" +
        "最初はsession_idを省き、続きを書くときは、返ってきたsession_idと同じplatformを渡します。" +
        "turn_indexは会話の最初を0とした順番です。platformは今使っているサービスを選びます。" +
        "AIの発言には、自分のモデル名が確かに分かるときだけmodelに書いてください。推測では書かないでください。" +
        "Claude Codeでの会話は自動で記録されるため、この道具を使わないでください。" +
        `鍵やパスワードは自動で伏せますが、完全ではないため書かないでください。${KEY_NOTE}`,
      inputSchema: appendLogInput,
      annotations: WRITES,
    },
    (input) => reply(() => appendAgentLogs(db, principal.agent_id, input, Date.now())),
  );
}
