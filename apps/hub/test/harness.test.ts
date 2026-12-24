import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

const tableExists = async () =>
  (await env.DB.prepare("SELECT 1 FROM sqlite_master WHERE name = 'probe'").first()) !== null;

describe("テストの仕組み", () => {
  it("データベースを読み書きできる", async () => {
    await env.DB.prepare("CREATE TABLE probe (n INTEGER)").run();
    await env.DB.prepare("INSERT INTO probe VALUES (?)").bind(7).run();
    expect(await env.DB.prepare("SELECT n FROM probe").first("n")).toBe(7);
  });

  it("前のテストのデータが残らない", async () => {
    expect(await tableExists()).toBe(false);
  });

  it("batchの途中で失敗すると、全体が取り消される", async () => {
    await env.DB.prepare("CREATE TABLE probe (n INTEGER UNIQUE)").run();
    const insert = env.DB.prepare("INSERT INTO probe VALUES (1)");
    await expect(env.DB.batch([insert, insert])).rejects.toThrow(/UNIQUE/);
    expect(await env.DB.prepare("SELECT count(*) AS c FROM probe").first("c")).toBe(0);
  });

  it("サーバーは、まだ何も公開しない", async () => {
    expect((await SELF.fetch("https://hub.test/")).status).toBe(404);
  });
});
