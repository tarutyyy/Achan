// 接続テスト用のMCPサーバー。本物のデータは置かない。
// URLに含まれる長い文字列(PATH_KEY)を知っている人だけが使え、EXPIRES_ATを過ぎると止まる。
import { DurableObject } from "cloudflare:workers";

const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];
const MAX_NOTES = 100;
const MAX_TEXT = 200;
const MAX_BODY = 20_000;

const TOOLS = [
  {
    name: "read_notes",
    title: "テスト用メモを読む",
    description: "接続テスト用のメモを新しい順に最大20件読みます。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "write_note",
    title: "テスト用メモを書く",
    description: "接続テスト用の短いメモを1件追加します。個人情報や秘密の情報は書かないでください。",
    inputSchema: {
      type: "object",
      properties: {
        author: { type: "string", maxLength: 40, description: "書き込むAIの名前と使用場所。例: ChatGPT スマホ" },
        text: { type: "string", maxLength: MAX_TEXT, description: "メモの本文" },
      },
      required: ["author", "text"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
];

export class Store extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS notes (id INTEGER PRIMARY KEY, author TEXT NOT NULL, text TEXT NOT NULL, at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY, what TEXT NOT NULL, client TEXT NOT NULL, at TEXT NOT NULL);`);
  }
  read() {
    return this.sql.exec("SELECT id, author, text, at FROM notes ORDER BY id DESC LIMIT 20").toArray();
  }
  write(author, text) {
    if (this.sql.exec("SELECT count(*) AS n FROM notes").one().n >= MAX_NOTES) return null;
    return this.sql.exec("INSERT INTO notes (author, text, at) VALUES (?, ?, ?) RETURNING id", author, text, new Date().toISOString()).one().id;
  }
  log(what, client) {
    this.sql.exec("INSERT INTO events (what, client, at) VALUES (?, ?, ?)", what, client, new Date().toISOString());
    this.sql.exec("DELETE FROM events WHERE id <= (SELECT max(id) FROM events) - 300");
  }
  events() {
    return this.sql.exec("SELECT what, client, at FROM events ORDER BY id DESC LIMIT 100").toArray();
  }
}

const result = (id, value) => ({ jsonrpc: "2.0", id, result: value });
const failure = (id, code, message) => ({ jsonrpc: "2.0", id, error: { code, message } });
const text = (value, isError = false) => ({ content: [{ type: "text", text: value }], isError });

async function callTool(store, params) {
  const args = params?.arguments ?? {};
  if (params?.name === "read_notes") {
    const notes = await store.read();
    return text(notes.length ? notes.map((n) => `#${n.id} [${n.author}] ${n.text} (${n.at})`).join("\n") : "メモはまだありません。");
  }
  if (params?.name === "write_note") {
    const ok = (v, max) => typeof v === "string" && v.trim() && v.length <= max;
    if (!ok(args.author, 40) || !ok(args.text, MAX_TEXT)) return text(`authorは40文字、textは${MAX_TEXT}文字までで指定してください。`, true);
    const id = await store.write(args.author, args.text);
    return id === null ? text("メモの件数が上限に達しました。", true) : text(`メモ #${id} を保存しました。`);
  }
  return null;
}

async function handle(message, store, client) {
  const { id, method, params } = message;
  if (id === undefined) return null; // 通知には返答しない
  await store.log(method === "tools/call" ? `tools/call ${String(params?.name).slice(0, 40)}` : String(method).slice(0, 60),
    method === "initialize" ? `${client} / ${String(params?.clientInfo?.name ?? "").slice(0, 60)}` : client);
  switch (method) {
    case "initialize":
      return result(id, {
        protocolVersion: VERSIONS.includes(params?.protocolVersion) ? params.protocolVersion : VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: "agent-chan-connection-test", version: "0.1.0" },
        instructions: "接続テスト専用です。read_notesで読み、write_noteで書けます。",
      });
    case "ping":
      return result(id, {});
    case "tools/list":
      return result(id, { tools: TOOLS });
    case "tools/call": {
      const value = await callTool(store, params);
      return value ? result(id, value) : failure(id, -32602, "Unknown tool");
    }
    default:
      return failure(id, -32601, "Method not found");
  }
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    const base = `/${env.PATH_KEY}`;
    if (!env.PATH_KEY || env.PATH_KEY.length < 32 || !pathname.startsWith(`${base}/`)) return new Response("Not found", { status: 404 });
    if (!(Date.now() < Date.parse(env.EXPIRES_AT))) return new Response("Test period is over", { status: 410 });

    const store = env.STORE.get(env.STORE.idFromName("test"));
    if (pathname === `${base}/status` && request.method === "GET") {
      return Response.json({ expires_at: env.EXPIRES_AT, notes: await store.read(), events: await store.events() }, { headers: { "cache-control": "no-store" } });
    }
    if (pathname !== `${base}/mcp`) return new Response("Not found", { status: 404 });
    if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { allow: "POST" } });

    const body = await request.text();
    if (body.length > MAX_BODY) return new Response("Too large", { status: 413 });
    let message;
    try { message = JSON.parse(body); } catch { return Response.json(failure(null, -32700, "Parse error"), { status: 400 }); }
    if (!message || typeof message !== "object" || Array.isArray(message) || message.jsonrpc !== "2.0") {
      return Response.json(failure(null, -32600, "Invalid request"), { status: 400 });
    }
    const reply = await handle(message, store, (request.headers.get("user-agent") ?? "unknown").slice(0, 120));
    return reply ? Response.json(reply) : new Response(null, { status: 202 });
  },
};
