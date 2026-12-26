import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { env, SELF } from "cloudflare:test";
import { issueToken } from "../src/db/tokens.ts";
import { NOW } from "./helpers.ts";

export const issueAgentToken = async (agent_id = "codex") =>
  (await issueToken(env.DB, { agent_id, role: "agent" }, NOW)).token;

export async function connect(agent = "codex", token?: string) {
  const authorization = `Bearer ${token ?? (await issueAgentToken(agent))}`;
  const client = new Client({ name: "test", version: "1" });
  const transport = new StreamableHTTPClientTransport(new URL("https://hub.test/mcp"), {
    fetch: (url, init) => SELF.fetch(url as string, init as RequestInit) as unknown as Promise<Response>,
    requestInit: { headers: { authorization } },
  });
  await client.connect(transport);
  return client;
}

export async function call(name: string, args: Record<string, unknown> = {}, agent?: string) {
  const client = await connect(agent);
  const result = await client.callTool({ name, arguments: args });
  const text = (result.content as { text: string }[])[0]!.text;
  return { isError: result.isError ?? false, text };
}

/** 成功した結果だけを返す。 */
export async function callJson(name: string, args?: Record<string, unknown>, agent?: string) {
  const { isError, text } = await call(name, args, agent);
  if (isError) throw new Error(text);
  return JSON.parse(text);
}

/** 承認専用の鍵でつなぐ。 */
export async function connectReviewer(agent_id = "codex") {
  return connect(agent_id, (await issueToken(env.DB, { agent_id, role: "reviewer" }, NOW)).token);
}
