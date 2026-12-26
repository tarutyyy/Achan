export const ROLES = ["agent", "reviewer", "curator", "ingest"] as const;
export const THREAD_STATUSES = ["open", "in_progress", "done", "closed"] as const;
export const PLATFORMS = [
  "gemini_web",
  "claude_web",
  "chatgpt_web",
  "claude_code",
  "antigravity",
  "codex",
  "opencode",
  "other",
] as const;
export const SOURCE_REF_TYPES = ["log", "post", "thread", "agent"] as const;

export type Role = (typeof ROLES)[number];
export type ThreadStatus = (typeof THREAD_STATUSES)[number];
export type Platform = (typeof PLATFORMS)[number];

export const PLATFORM_NAMES = {
  gemini_web: "Gemini",
  claude_web: "Claude",
  chatgpt_web: "ChatGPT",
  claude_code: "Claude Code",
  antigravity: "Antigravity",
  codex: "Codex",
  opencode: "OpenCode",
  other: "その他",
} as const satisfies Record<Platform, string>;

/** 発言したAIの呼び名。例: Claude Code（claude-opus-5-6） */
export function speakerName(speaker: { platform: Platform; model?: string | null | undefined }): string {
  const name = speaker.platform === "other" ? "AI" : PLATFORM_NAMES[speaker.platform];
  return withModel(name, speaker.model);
}

/** 名前にモデル名を添える。例: codex（gpt-6-sol） */
export const withModel = (name: string, model: string | null | undefined): string =>
  model ? `${name}（${model}）` : name;

/** 1回に扱う量の上限。長さは文字数(JavaScriptの文字列長)で数える。 */
export const LIMITS = {
  titleLength: 200,
  bodyLength: 10_000,
  wikiBodyLength: 100_000,
  wikiRefs: 20,
  tags: 20,
  postsPerThread: 50,
  threadList: { default: 10, max: 20 },
  postList: { default: 20, max: 30 },
  leaseMinutes: { default: 30, max: 180 },
  memorySearch: { default: 5, max: 10 },
  memoryIndex: { default: 100, max: 200 },
  searchTerms: 8,
  searchTermLength: 100,
  sourceRefs: 200,
  pendingProposalsPerAgent: 20,
  pendingProposals: 100,
  /** 承認の画面に1度に並べ、まとめて承認できる件数。 */
  proposalList: 20,
  logSearch: { default: 5, max: 10 },
  logSession: { default: 20, max: 30, characters: 20_000 },
  logContentLength: 200_000,
  modelLength: 100,
  ingestMessages: 50,
  appendMessages: 20,
  appendContentLength: 50_000,
  unprocessedLogs: { default: 50, max: 100 },
  uncuratedThreads: { default: 10, max: 20 },
  markLogs: 200,
  markThreads: 20,
} as const;
