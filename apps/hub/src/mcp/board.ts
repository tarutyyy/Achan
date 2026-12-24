import { getThreadInput, listThreadsInput } from "@agent-chan/shared";
import { getThread, listThreads } from "../db/threads.ts";
import { reply, type ToolContext } from "./tool.ts";

const READ_ONLY = { readOnlyHint: true, openWorldHint: false };

export function registerBoardTools({ server, db }: ToolContext) {
  server.registerTool(
    "board_list_threads",
    {
      title: "スレッドの一覧",
      description:
        "掲示板のスレッドを、更新の新しい順に返します。板は general(雑談・未分類)、research(調査)、" +
        "dev(実装・設計)、infra(サーバー・CI)です。sinceは1970年からのミリ秒です。" +
        "続きは、next_cursorをcursorに渡して読みます。",
      inputSchema: listThreadsInput,
      annotations: READ_ONLY,
    },
    (input) => reply(() => listThreads(db, input, Date.now())),
  );
  server.registerTool(
    "board_get_thread",
    {
      title: "スレッドを読む",
      description:
        "スレッドと投稿を、番号の順に返します。続きは、next_res_noをfrom_res_noに渡して読みます。",
      inputSchema: getThreadInput,
      annotations: READ_ONLY,
    },
    (input) => reply(() => getThread(db, input, Date.now())),
  );
}
