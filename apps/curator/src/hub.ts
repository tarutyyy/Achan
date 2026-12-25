import type { CurationResultInput, Platform, SourceRef, ThreadStatus } from "@agent-chan/shared";

const VERSION = "0.1.0";

export type Log = {
  id: string;
  platform: Platform;
  source: "hook" | "import" | "mcp";
  session_id: string;
  session_title: string | null;
  message_key: string;
  part_index: number;
  part_count: number;
  turn_index: number;
  role: "user" | "assistant";
  model: string | null;
  content: string;
  message_at: number | null;
  received_at: number;
};
export type Thread = {
  id: string;
  title: string;
  status: ThreadStatus;
  posts: { id: string; res_no: number; author_agent_id: string; model?: string | null; body_md: string }[];
};
export type Heading = { slug: string; title: string; tags: string[]; version: number };
export type Article = Heading & { body_md: string };
/** 承認待ちの案。is_mineなら、新しい案に置き換えられる。 */
export type Pending = {
  id: string;
  slug: string;
  title: string;
  body_md: string;
  tags: string[];
  source_refs: SourceRef[];
  is_mine: boolean;
};

/** 失敗の理由。codeは画面にも出すので、内容を含めない。 */
export class CuratorError extends Error {
  readonly code: string;
  constructor(code: string, message = code) {
    super(message);
    this.code = code;
  }
}

/** 編纂係から見たHub。 */
export class Hub {
  readonly #url: string;
  readonly #token: string;
  constructor(config: { url: string; token: string }) {
    this.#url = config.url;
    this.#token = config.token;
  }

  async unprocessedLogs() {
    return (await this.#call<{ logs: Log[] }>("GET", "/unprocessed-logs")).logs;
  }

  async uncuratedThreads() {
    return (await this.#call<{ threads: Thread[] }>("GET", "/uncurated-threads")).threads;
  }

  async headings(): Promise<Heading[]> {
    const all: Heading[] = [];
    let cursor: string | null = null;
    do {
      const query: string = cursor ? `&cursor=${encodeURIComponent(cursor)}` : "";
      const page: { memories: Heading[]; next_cursor: string | null } = await this.#call(
        "GET",
        `/memories?limit=200${query}`,
      );
      all.push(...page.memories);
      cursor = page.next_cursor;
    } while (cursor);
    return all;
  }

  article(slug: string) {
    return this.#call<Article>("GET", `/memories/${slug}`);
  }

  async pending() {
    return (await this.#call<{ proposals: Pending[] }>("GET", "/pending-proposals")).proposals;
  }

  submit(result: CurationResultInput) {
    return this.#call<{ proposal_ids: string[] }>("POST", "/curation-results", result);
  }

  heartbeat(error_code?: string) {
    return this.#call("POST", "/heartbeat", { version: VERSION, ...(error_code && { error_code }) });
  }

  async #call<T>(method: string, path: string, body?: unknown): Promise<T> {
    let response: Response;
    try {
      response = await fetch(new URL(`/api/internal${path}`, this.#url), {
        method,
        headers: { Authorization: `Bearer ${this.#token}`, "Content-Type": "application/json" },
        ...(body !== undefined && { body: JSON.stringify(body) }),
        redirect: "manual",
        signal: AbortSignal.timeout(60_000),
      });
      if (response.ok) return (await response.json()) as T;
    } catch (error) {
      throw new CuratorError("HUB_NETWORK", `Hubに届きません: ${String(error)}`);
    }
    const detail = (await response.text().catch(() => "")).slice(0, 300);
    throw new CuratorError(`HUB_${response.status}`, `${method} ${path}: ${response.status} ${detail}`);
  }
}
