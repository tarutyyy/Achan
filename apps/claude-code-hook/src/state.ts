import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type Position, START } from "./transcript.ts";

/** 会話ごとの送信状況。送り終えた位置だけを持ち、発言の内容は残さない。 */
export type Session = {
  session_id: string;
  path: string;
  position: Position;
  /** 記録しない会話。一度決めたら、場所を移っても戻さない。 */
  excluded: boolean;
  touched_at: number;
};

const KEEP_MS = 60 * 24 * 60 * 60_000;
export const isSessionId = (value: unknown): value is string =>
  typeof value === "string" && /^[\w-]{1,100}$/.test(value);

export class Sessions {
  readonly #dir: string;
  constructor(stateDir: string) {
    this.#dir = join(stateDir, "sessions");
  }

  async touch(input: { session_id: string; path: string; excluded: boolean; now: number }) {
    const known = await this.get(input.session_id);
    await this.save({
      session_id: input.session_id,
      path: input.path,
      position: known?.position ?? START,
      excluded: input.excluded || (known?.excluded ?? false),
      touched_at: input.now,
    });
  }

  async get(id: string): Promise<Session | null> {
    try {
      return JSON.parse(await readFile(join(this.#dir, `${id}.json`), "utf8")) as Session;
    } catch {
      // なくなっても壊れても、最初から送り直せば受け取り側が重複を省く
      return null;
    }
  }

  /** 途中で電源が切れても壊れないよう、別名で書いてから置き換える。 */
  async save(session: Session) {
    await mkdir(this.#dir, { recursive: true, mode: 0o700 });
    const path = join(this.#dir, `${session.session_id}.json`);
    const temporary = `${path}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify(session), { mode: 0o600 });
    await rename(temporary, path);
  }

  async remove(id: string) {
    await rm(join(this.#dir, `${id}.json`), { force: true });
  }

  /** 古いものから順に返す。長く使っていない会話の状況は捨てる。 */
  async list(now: number): Promise<Session[]> {
    const names = await readdir(this.#dir).catch(() => []);
    const sessions: Session[] = [];
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      const session = await this.get(name.slice(0, -".json".length));
      if (session === null) continue;
      if (session.touched_at < now - KEEP_MS) await this.remove(session.session_id);
      else sessions.push(session);
    }
    return sessions.sort((a, b) => a.touched_at - b.touched_at);
  }
}
