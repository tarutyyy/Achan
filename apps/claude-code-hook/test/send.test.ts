import { createHash } from "node:crypto";
import { appendFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { heartbeatInput, type IngestLogsInput, ingestLogsInput } from "@agent-chan/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Client } from "../src/client.ts";
import { sendAll, split } from "../src/send.ts";
import { Sessions } from "../src/state.ts";
import { assistant, line, user } from "./lines.ts";

let dir: string;
let server: Server;
let url: string;
let sessions: Sessions;
/** 受け取った内容。respondで、応答の番号を変えられる。 */
let logs: IngestLogsInput[];
let beats: unknown[];
let respond: (path: string, body: string) => number;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "achan-hook-"));
  sessions = new Sessions(join(dir, "state"));
  logs = [];
  beats = [];
  respond = () => 200;
  server = createServer(async (request, response) => {
    const body = await text(request);
    if (Buffer.byteLength(body) > 4 * 1024 * 1024) return void response.writeHead(413).end();
    const status = request.headers.authorization === "Bearer t" ? respond(request.url!, body) : 401;
    // 本物と同じ検査を通った分だけ、届いたとみなす
    if (status === 200 && request.url === "/api/ingest/logs") logs.push(ingestLogsInput.parse(JSON.parse(body)));
    if (status === 200 && request.url === "/api/ingest/heartbeat") beats.push(heartbeatInput.parse(JSON.parse(body)));
    response.writeHead(status, status === 302 ? { Location: "/elsewhere" } : {}).end("{}");
  }).listen(0, "127.0.0.1");
  await new Promise((done) => server.once("listening", done));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  server.close();
  await rm(dir, { recursive: true });
});

const conversation = async (id: string, lines: string[], excluded = false) => {
  const path = join(dir, `${id}.jsonl`);
  await writeFile(path, lines.map((l) => l.replaceAll('"s1"', `"${id}"`)).join(""));
  await sessions.touch({ session_id: id, path, excluded, now: Date.now() });
  return path;
};
const send = (token = "t", delays = [1, 1]) =>
  sendAll(sessions, new Client({ url, token }, delays), { now: Date.now(), version: "test" });
const received = () => logs.flatMap((l) => l.messages.map((m) => m.content));

describe("会話の送信", () => {
  it("新しい発言だけを送り、動いていることを知らせる", async () => {
    const path = await conversation("s1", [user("質問"), assistant([{ type: "text", text: "答え" }])]);
    expect(await send()).toEqual({ sent: 2, error_code: null });
    await appendFile(path, user("続き"));
    expect(await send()).toEqual({ sent: 1, error_code: null });
    expect(await send()).toEqual({ sent: 0, error_code: null });
    expect(received()).toEqual(["質問", "答え", "続き"]);
    expect(logs.at(-1)).toMatchObject({ platform: "claude_code", source: "hook", session_id: "s1", session_title: "質問" });
    expect(logs.at(-1)!.messages[0]!.turn_index).toBe(2);
    expect(beats).toHaveLength(3);
  });

  it("AIの発言には、モデル名を付けて送る", async () => {
    const message = { role: "assistant", model: "claude-opus-5-6", content: [{ type: "text", text: "答え" }] };
    await conversation("s1", [user("質問"), assistant("", { message })]);
    await send();
    expect(logs[0]!.messages.map((m) => m.model)).toEqual([undefined, "claude-opus-5-6"]);
  });

  it("鍵やパスワードは、題名も本文も伏せてから送る", async () => {
    await conversation("s1", [user("password=hunter2hunter2 で入れない")]);
    await send();
    expect(JSON.stringify(logs)).not.toContain("hunter2");
    expect(received()[0]).toContain("[REDACTED:");
    expect(logs[0]!.session_title).toContain("[REDACTED:");
  });

  it("長い会話や長い発言も、分けてすべて送る", async () => {
    const long = "長い文章😀".repeat(400_000);
    await conversation("s1", [
      ...Array.from({ length: 120 }, (_, i) => user(`発言${i}`)),
      user(long),
      user("最後"),
    ]);
    expect((await send()).error_code).toBeNull();
    expect(logs.every((l) => l.messages.length <= 50)).toBe(true);
    const messages = logs.flatMap((l) => l.messages);
    expect(new Set(messages.map((m) => m.message_key)).size).toBe(122);
    const parts = messages.filter((m) => m.part_count > 1);
    expect(parts.map((m) => m.content).join("") === long).toBe(true);
    expect(parts[0]!.content_hash).toBe(createHash("sha256").update(long).digest("hex"));
    expect(received().at(-1)).toBe("最後");
  });

  it("絵文字の途中では分けない", () => {
    expect(split("ab😀cd", 3)).toEqual(["ab", "😀c", "d"]);
  });
});

describe("失敗したとき", () => {
  it("一時的な失敗は、間隔を空けて送り直す", async () => {
    let failures = 2;
    respond = () => (failures-- > 0 ? 503 : 200);
    await conversation("s1", [user("質問")]);
    expect(await send()).toEqual({ sent: 1, error_code: null });
  });

  it("届かなければ残しておき、次の機会に途中から送る", async () => {
    await conversation("s1", Array.from({ length: 120 }, (_, i) => user(`発言${i}`)));
    let calls = 0;
    respond = () => (++calls === 1 ? 200 : 503);
    expect((await send()).error_code).toBe("HTTP_503");
    expect(received()).toHaveLength(50);

    respond = () => 200;
    expect(await send()).toEqual({ sent: 70, error_code: null });
    expect(received()).toEqual(Array.from({ length: 120 }, (_, i) => `発言${i}`));
  });

  it("分けた発言の途中で切れたら、その発言の最初から送り直す", async () => {
    await conversation("s1", [user("前の発言"), user("あ".repeat(900_000))]);
    let calls = 0;
    respond = (path) => (path.endsWith("/logs") && ++calls === 3 ? 400 : 200);
    expect((await send()).error_code).toBe("REJECTED");
    expect((await sessions.get("s1"))!.position.turn).toBe(1);
    logs = [];
    await send();
    expect(logs.flatMap((l) => l.messages.map((m) => m.part_index))).toEqual([0, 1, 2, 3, 4]);
  });

  it("相手がいなくても、エラーを投げずに終わる", async () => {
    await conversation("s1", [user("質問")]);
    server.close();
    server.closeAllConnections();
    expect(await send()).toEqual({ sent: 0, error_code: "NETWORK" });
    expect((await sessions.get("s1"))!.position.offset).toBe(0);
  });

  it("トークンが無効なら、繰り返さずにやめる", async () => {
    await conversation("s1", [user("質問")]);
    expect((await send("bad", [60_000])).error_code).toBe("HTTP_401");
  });

  it("転送された先には送らない", async () => {
    await conversation("s1", [user("質問")]);
    const paths: string[] = [];
    respond = (path) => (paths.push(path), 302);
    expect((await send()).error_code).toBe("HTTP_302");
    expect(paths).toEqual(["/api/ingest/logs"]);
  });

  it("1つの会話が断られても、ほかの会話は送って知らせる", async () => {
    await conversation("bad", [user("断られる")]);
    await conversation("good", [user("届く")]);
    respond = (_, body) => (body.includes("断られる") ? 400 : 200);
    expect(await send()).toEqual({ sent: 1, error_code: "REJECTED" });
    expect(received()).toEqual(["届く"]);
    expect(beats).toMatchObject([{ error_code: "REJECTED" }]);
  });

  it("会話の形式が変わったら知らせる", async () => {
    await conversation("s1", [line({ type: "user", message: "形が違う" })]);
    expect((await send()).error_code).toBe("TRANSCRIPT_FORMAT");
  });

  it("会話ファイルが消えていたら、その会話を終わりにする", async () => {
    await rm(await conversation("s1", [user("質問")]));
    expect(await send()).toEqual({ sent: 0, error_code: null });
    expect(await sessions.get("s1")).toBeNull();
  });
});

describe("記録しない会話", () => {
  it("除外した会話は送らず、あとで場所を移っても戻らない", async () => {
    const path = await conversation("s1", [user("秘密")], true);
    await sessions.touch({ session_id: "s1", path, excluded: false, now: Date.now() });
    expect((await send()).sent).toBe(0);
    expect(logs).toEqual([]);
  });
});
