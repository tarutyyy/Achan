export type Config = {
  /** 例: https://achan.tarutyyy.boo */
  url: string;
  token: string;
  /** この場所で始めた会話は記録しない。 */
  exclude_dirs?: string[];
  /** Wikiの見出しを読むための、agentのトークン。なければ会話の開始時に何も渡さない。 */
  read_token?: string;
  /** フォルダ名と記事の名前が違うときの対応。例: { "/home/me/Git/Achan": "agent-chan" } */
  wiki_prefixes?: Record<string, string>;
};

/** 送信に失敗した。retryableなら、時間を空ければ直る見込みがある。 */
export class SendError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  constructor(code: string, retryable: boolean) {
    super(code);
    this.code = code;
    this.retryable = retryable;
  }
}

const TIMEOUT_MS = 20_000;
export const RETRY_DELAYS_MS = [1_000, 5_000, 30_000];

export class Client {
  readonly #config: Config;
  readonly #delays: number[];
  constructor(config: Config, delays = RETRY_DELAYS_MS) {
    this.#config = config;
    this.#delays = delays;
  }

  async post(path: string, body: unknown): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.#once(path, body);
      } catch (error) {
        const delay = this.#delays[attempt];
        if (!(error instanceof SendError) || !error.retryable || delay === undefined) throw error;
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  }

  async #once(path: string, body: unknown) {
    let response: Response;
    try {
      response = await fetch(new URL(path, this.#config.url), {
        method: "POST",
        headers: { Authorization: `Bearer ${this.#config.token}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
        // 別の場所へ転送されたときに、トークンや会話を送らない
        redirect: "manual",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      await response.arrayBuffer();
    } catch {
      throw new SendError("NETWORK", true);
    }
    if (response.ok) return;
    const retryable = response.status === 429 || response.status >= 500;
    throw new SendError(`HTTP_${response.status}`, retryable);
  }
}
