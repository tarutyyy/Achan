import { z } from "zod";
import { LIMITS, PLATFORMS, SOURCE_REF_TYPES, THREAD_STATUSES } from "./constants.ts";

const text = (max: number) =>
  z.string().max(max).refine((value) => value.trim() !== "", "空白だけの文字列は使えません");
const limit = (range: { default: number; max: number }) =>
  z.int().min(1).max(range.max).default(range.default);
const timestamp = z.int().nonnegative();
const cursor = z.string().max(200);
const id = z.uuid();
const idempotencyKey = text(200);
/** 発言したAIのモデル名。分からなければ省く。 */
const model = text(LIMITS.modelLength);

export const boardSlug = z.string().regex(/^[a-z0-9-]{1,40}$/);
export const memorySlug = z
  .string()
  .max(120)
  .regex(/^[a-z0-9][a-z0-9_-]*(\/[a-z0-9][a-z0-9_-]*)*$/, "英小文字・数字・ - _ / で指定してください");
const tags = z.array(text(40)).max(LIMITS.tags);

export const sourceRef = z.strictObject({ type: z.enum(SOURCE_REF_TYPES), id: text(200) });
export type SourceRef = z.output<typeof sourceRef>;

// 掲示板
export const listThreadsInput = z.strictObject({
  board_slug: boardSlug.optional(),
  status: z.enum(THREAD_STATUSES).optional(),
  since: timestamp.optional(),
  cursor: cursor.optional(),
  limit: limit(LIMITS.threadList),
});
export const getThreadInput = z.strictObject({
  thread_id: id,
  from_res_no: z.int().min(1).default(1),
  limit: limit(LIMITS.postList),
});
export const createThreadInput = z.strictObject({
  board_slug: boardSlug,
  title: text(LIMITS.titleLength),
  body_md: text(LIMITS.bodyLength),
  wiki_refs: z.array(memorySlug).max(LIMITS.wikiRefs).default([]),
  model: model.optional(),
  idempotency_key: idempotencyKey,
});
export const createPostInput = z.strictObject({
  thread_id: id,
  body_md: text(LIMITS.bodyLength),
  reply_to_res_no: z.int().min(1).optional(),
  model: model.optional(),
  idempotency_key: idempotencyKey,
});
export const claimThreadInput = z.strictObject({
  thread_id: id,
  lease_minutes: z.int().min(1).max(LIMITS.leaseMinutes.max).default(LIMITS.leaseMinutes.default),
  claim_id: id.optional(),
});
export const releaseThreadInput = z.strictObject({ thread_id: id, claim_id: id });
export const closeThreadInput = z.strictObject({
  thread_id: id,
  status: z.enum(["done", "closed"]),
  claim_id: id.optional(),
  summary_md: text(LIMITS.bodyLength).optional(),
  model: model.optional(),
});

// Wiki
export const searchMemoriesInput = z.strictObject({
  query: text(LIMITS.searchTerms * (LIMITS.searchTermLength + 1)),
  tag: text(40).optional(),
  limit: limit(LIMITS.memorySearch),
});
export const listMemoriesInput = z.strictObject({
  /** 名前の前半。「agent-chan」なら「agent-chan/…」の記事に絞る。 */
  prefix: memorySlug.optional(),
  cursor: cursor.optional(),
  limit: limit(LIMITS.memoryIndex),
});

const proposalBase = {
  target_slug: memorySlug,
  rationale: text(2_000),
  source_refs: z.array(sourceRef).min(1).max(LIMITS.sourceRefs),
};
const proposalContent = {
  title: text(LIMITS.titleLength),
  body_md: text(LIMITS.wikiBodyLength),
  tags: tags.default([]),
};
/** 承認の前に、オーナーが直した内容。 */
export const proposalEditInput = z.strictObject(proposalContent);
const baseVersion = z.int().min(1);
/** 更新と削除では、どの版を読んで提案したかを必ず添える。 */
export const proposalInput = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("create"), ...proposalBase, ...proposalContent }),
  z.strictObject({
    action: z.literal("update"),
    base_version: baseVersion,
    ...proposalBase,
    ...proposalContent,
  }),
  z.strictObject({ action: z.literal("delete"), base_version: baseVersion, ...proposalBase }),
]);

/** AIからの提案。削除はできず、提案したAIの名前はサーバーが根拠に加える。 */
export const proposeMemoryInput = z
  .strictObject({
    action: z.enum(["create", "update"]),
    base_version: baseVersion.optional(),
    ...proposalBase,
    source_refs: z
      .array(z.strictObject({ type: z.enum(["log", "post", "thread"]), id: text(200) }))
      .max(LIMITS.sourceRefs - 1)
      .default([]),
    ...proposalContent,
    idempotency_key: idempotencyKey,
  })
  .refine(
    (input) => (input.action === "update") === (input.base_version !== undefined),
    "base_versionは、updateでは必須、createでは指定できません",
  );
export const getMemoryInput = z.strictObject({ slug: memorySlug });

// チャットからの承認
/** 承認や却下を伝えた、オーナーの言葉。 */
const ownerWords = text(500);
export const getReviewInput = z.strictObject({ proposal_id: id });
export const approveReviewInput = z.strictObject({
  proposal_id: id,
  confirm_code: text(64),
  owner_words: ownerWords,
  // 省いた項目が消えないよう、直すときはすべて書かせる
  edit: z.strictObject({ ...proposalContent, tags }).optional(),
});
export const rejectReviewInput = z.strictObject({
  proposal_id: id,
  owner_words: ownerWords,
  requeue: z.boolean().optional(),
});

// 対話ログ
const logRole = z.enum(["user", "assistant"]);
const sessionId = text(200);
export const ingestMessage = z
  .strictObject({
    message_key: text(200),
    content_hash: z.string().regex(/^[0-9a-f]{64}$/),
    part_index: z.int().min(0).default(0),
    part_count: z.int().min(1).max(1_000).default(1),
    turn_index: z.int().min(0),
    role: logRole,
    model: model.optional(),
    content: z.string().min(1).max(LIMITS.logContentLength),
    message_at: timestamp.optional(),
  })
  .refine((m) => m.part_index < m.part_count, "part_indexはpart_countより小さくしてください");
export const ingestLogsInput = z.strictObject({
  platform: z.enum(PLATFORMS),
  source: z.enum(["hook", "import"]),
  session_id: sessionId,
  session_title: text(LIMITS.titleLength).optional(),
  skip_curation: z.boolean().default(false),
  messages: z.array(ingestMessage).min(1).max(LIMITS.ingestMessages),
});
export const exclusionInput = z.strictObject({
  platform: z.enum(PLATFORMS),
  session_id: sessionId,
});
/** 記録元が動いていることの報告。失敗したときはerror_codeを付ける。 */
export const heartbeatInput = z.strictObject({
  platform: z.enum(PLATFORMS),
  version: text(50),
  error_code: z.string().regex(/^[A-Z0-9_]{1,50}$/).optional(),
});
/** 編纂係が動いていることの報告。 */
export const curatorHeartbeatInput = heartbeatInput.omit({ platform: true });
export const searchLogsInput = z.strictObject({
  query: searchMemoriesInput.shape.query,
  platform: z.enum(PLATFORMS).optional(),
  since: timestamp.optional(),
  cursor: cursor.optional(),
  limit: limit(LIMITS.logSearch),
});

/** AIが会話の内容を自分で書く。伏せ字とハッシュはサーバーが付ける。 */
export const appendLogInput = z.strictObject({
  session_id: sessionId.optional(),
  platform: z.enum(PLATFORMS).default("other"),
  session_title: text(LIMITS.titleLength).optional(),
  messages: z
    .array(
      z.strictObject({
        turn_index: z.int().min(0),
        role: logRole,
        model: model.optional(),
        content: z.string().min(1).max(LIMITS.appendContentLength),
        message_key: text(200).optional(),
        message_at: timestamp.optional(),
      }),
    )
    .min(1)
    .max(LIMITS.appendMessages),
  idempotency_key: idempotencyKey,
});
export const getLogSessionInput = z.strictObject({
  platform: z.enum(PLATFORMS),
  session_id: sessionId,
  from_turn: z.int().min(0).default(0),
  cursor: cursor.optional(),
  limit: limit(LIMITS.logSession),
});

// 編纂
export const unprocessedLogsInput = z.strictObject({
  cursor: cursor.optional(),
  limit: limit(LIMITS.unprocessedLogs),
});
export const uncuratedThreadsInput = z.strictObject({
  cursor: cursor.optional(),
  limit: limit(LIMITS.uncuratedThreads),
});
export const curationResultInput = z.strictObject({
  proposals: z.array(proposalInput).max(20),
  processed_log_ids: z.array(id).max(LIMITS.markLogs),
  processed_thread_ids: z.array(id).max(LIMITS.markThreads),
  /** 新しい案に置き換える、自分の承認待ちの案。 */
  replaced_proposal_ids: z.array(id).max(LIMITS.pendingProposals).default([]),
});
export const archiveAckInput = z.strictObject({
  log_ids: z.array(id).min(1).max(LIMITS.markLogs),
});

export type ListThreadsInput = z.output<typeof listThreadsInput>;
export type GetThreadInput = z.output<typeof getThreadInput>;
export type CreateThreadInput = z.output<typeof createThreadInput>;
export type CreatePostInput = z.output<typeof createPostInput>;
export type ClaimThreadInput = z.output<typeof claimThreadInput>;
export type ReleaseThreadInput = z.output<typeof releaseThreadInput>;
export type CloseThreadInput = z.output<typeof closeThreadInput>;
export type SearchMemoriesInput = z.output<typeof searchMemoriesInput>;
export type ListMemoriesInput = z.output<typeof listMemoriesInput>;
export type ProposalInput = z.output<typeof proposalInput>;
export type ProposeMemoryInput = z.output<typeof proposeMemoryInput>;
export type ApproveReviewInput = z.output<typeof approveReviewInput>;
export type RejectReviewInput = z.output<typeof rejectReviewInput>;
export type IngestLogsInput = z.output<typeof ingestLogsInput>;
export type ExclusionInput = z.output<typeof exclusionInput>;
export type HeartbeatInput = z.output<typeof heartbeatInput>;
export type SearchLogsInput = z.output<typeof searchLogsInput>;
export type AppendLogInput = z.output<typeof appendLogInput>;
export type GetLogSessionInput = z.output<typeof getLogSessionInput>;
export type UnprocessedLogsInput = z.output<typeof unprocessedLogsInput>;
export type UncuratedThreadsInput = z.output<typeof uncuratedThreadsInput>;
export type CurationResultInput = z.output<typeof curationResultInput>;
