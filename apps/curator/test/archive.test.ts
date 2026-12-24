import { appendFile, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { archive } from "../src/archive.ts";
import { withLock } from "../src/lock.ts";
import { log } from "./fixtures.ts";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "achan-curator-"));
});
afterEach(() => rm(dir, { recursive: true }));

describe("ログの退避", () => {
  const ids = async (file: string) =>
    (await readFile(join(dir, file), "utf8")).trim().split("\n").map((l) => (JSON.parse(l) as { id: string }).id);

  it("同じログを何度退避しても、1つだけ残る", async () => {
    expect(await archive(dir, [log(1, "a"), log(2, "b")])).toBe(2);
    expect(await archive(dir, [log(2, "b"), log(3, "c")])).toBe(1);
    expect(await ids("2026-12-24.jsonl")).toEqual([log(1, "").id, log(2, "").id, log(3, "").id]);
    expect((await stat(join(dir, "2026-12-24.jsonl"))).mode & 0o777).toBe(0o600);
  });

  it("受け取った日(日本時間)で分ける", async () => {
    await archive(dir, [log(1, "a"), log(2, "b", { received_at: Date.parse("2026-12-24T15:30:00Z") })]);
    expect((await readdir(dir)).sort()).toEqual(["2026-12-24.jsonl", "2026-12-25.jsonl"]);
  });

  it("前回の書き込みが途中で切れていても、続きを正しく書く", async () => {
    await archive(dir, [log(1, "a")]);
    await appendFile(join(dir, "2026-12-24.jsonl"), '{"id":"途中');
    await archive(dir, [log(2, "b")]);
    const lines = (await readFile(join(dir, "2026-12-24.jsonl"), "utf8")).trim().split("\n");
    expect(JSON.parse(lines[2]!)).toMatchObject({ content: "b" });
  });
});

describe("二重起動の防止", () => {
  it("動いている間は次を始めず、終われば始められる", async () => {
    const path = join(dir, "lock");
    const inner = await withLock(path, () => withLock(path, async () => "二重"));
    expect(inner).toBeNull();
    expect(await withLock(path, async () => "次")).toBe("次");
  });

  it("失敗しても、電源が切れて残っていても、次は始められる", async () => {
    const path = join(dir, "lock");
    await expect(withLock(path, () => Promise.reject(new Error("失敗")))).rejects.toThrow("失敗");
    await writeFile(path, "999999999");
    expect(await withLock(path, async () => "次")).toBe("次");
  });
});
