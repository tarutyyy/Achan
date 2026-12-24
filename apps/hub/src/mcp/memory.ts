import {
  getMemoryInput,
  LIMITS,
  type ProposalInput,
  type ProposeMemoryInput,
  proposeMemoryInput,
  searchMemoriesInput,
} from "@agent-chan/shared";
import { assertRefsExist } from "../db/curation.ts";
import { getMemory, searchMemories } from "../db/memories.ts";
import { submitProposal } from "../db/proposals.ts";
import { KEY_NOTE, READ_ONLY, reply, type ToolContext, WRITES } from "./tool.ts";

function toProposal(input: ProposeMemoryInput, agentId: string): ProposalInput {
  const { action, base_version, idempotency_key: _, source_refs, ...rest } = input;
  const common = { ...rest, source_refs: [...source_refs, { type: "agent" as const, id: agentId }] };
  return action === "create" ? { action, ...common } : { action, base_version: base_version!, ...common };
}

export function registerMemoryTools({ server, db, principal }: ToolContext) {
  const agentId = principal.agent_id;
  server.registerTool(
    "memory_search",
    {
      title: "Wikiを検索する",
      description:
        "共有のWikiを検索し、記事の見出しと抜粋を返します。空白で区切ると、すべての語を含む記事を探します。" +
        "全文はmemory_getで読めます。",
      inputSchema: searchMemoriesInput,
      annotations: READ_ONLY,
    },
    (input) => reply(async () => ({ memories: await searchMemories(db, input) })),
  );
  server.registerTool(
    "memory_get",
    {
      title: "Wikiの記事を読む",
      description: "記事の全文、版、根拠を返します。",
      inputSchema: getMemoryInput,
      annotations: READ_ONLY,
    },
    ({ slug }) => reply(() => getMemory(db, slug)),
  );
  server.registerTool(
    "memory_propose",
    {
      title: "Wikiの更新を提案する",
      description:
        "記事の作成(create)か更新(update)を提案します。オーナーが承認するまで、Wikiは変わりません。" +
        "updateでは、memory_getで読んだ版をbase_versionに渡し、変えない部分も含めた記事の全文をbody_mdに書いてください。" +
        "createではbase_versionを省きます。target_slugは「infra/d1」のような英数字の名前です。" +
        "rationaleには理由を、source_refsには根拠の投稿やスレッドのIDを書きます。" +
        `承認待ちにできるのは${LIMITS.pendingProposalsPerAgent}件までです。${KEY_NOTE}`,
      inputSchema: proposeMemoryInput,
      annotations: WRITES,
    },
    (input) =>
      reply(async () => {
        await assertRefsExist(db, input.source_refs);
        const { proposal, deduplicated } = await submitProposal(
          db,
          toProposal(input, agentId),
          {
            agent_id: agentId,
            idempotency_key: input.idempotency_key,
            pending_limit: LIMITS.pendingProposalsPerAgent,
          },
          Date.now(),
        );
        return { proposal_id: proposal.id, status: proposal.status, deduplicated };
      }),
  );
}
