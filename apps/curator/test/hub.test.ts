import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Hub } from "../src/hub.ts";

let server: Server;
let hub: Hub;
let reply: (url: string) => [number, unknown];
beforeEach(async () => {
  server = createServer((request, response) => {
    const [status, body] = request.headers.authorization === "Bearer t" ? reply(request.url!) : [401, {}];
    response.writeHead(status).end(JSON.stringify(body));
  }).listen(0, "127.0.0.1");
  await new Promise((done) => server.once("listening", done));
  hub = new Hub({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token: "t" });
});
afterEach(() => void server.close());

describe("Hubとのやり取り", () => {
  it("Wikiの見出しは、最後のページまで集める", async () => {
    const page = (slug: string, next_cursor: string | null) => ({ memories: [{ slug }], next_cursor });
    reply = (url) => [200, url.includes("cursor=c%2B1") ? page("b", null) : page("a", "c+1")];
    expect((await hub.headings()).map((h) => h.slug)).toEqual(["a", "b"]);
  });

  it("失敗は、理由の分かる番号で知らせる", async () => {
    reply = () => [409, { error: { code: "ALREADY_PROCESSED" } }];
    await expect(hub.unprocessedLogs()).rejects.toMatchObject({ code: "HUB_409" });
    server.close();
    server.closeAllConnections();
    await expect(hub.unprocessedLogs()).rejects.toMatchObject({ code: "HUB_NETWORK" });
  });
});
