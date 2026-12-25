import type { ProposalInput } from "@agent-chan/shared";
import { archive } from "./archive.ts";
import type { Runner } from "./claude.ts";
import type { Article, Hub } from "./hub.ts";
import { buildMaterial } from "./material.ts";
import { propose } from "./propose.ts";
import { selectTargets } from "./select.ts";

/** 1回の起動で繰り返す回数。1回につき推論を最大2回行う。 */
export const MAX_ROUNDS = 3;

export type CurateOptions = {
  hub: Pick<Hub, "unprocessedLogs" | "uncuratedThreads" | "headings" | "article" | "pending" | "submit">;
  runner: Runner;
  archiveDir: string;
  /** 予行。退避も登録もせず、結果だけを返す。 */
  dryRun?: boolean;
  onRound?: (round: Round) => void;
};
export type Round = { logs: number; threads: number; proposals: ProposalInput[] };

/**
 * 材料がなくなるか、上限の回数まで編纂する。
 * 途中で失敗したら、その回の材料は未処理のまま残り、次の起動でやり直す。
 */
export async function curate(options: CurateOptions): Promise<Round[]> {
  const rounds: Round[] = [];
  // 予行では処理済みにしないため、繰り返しても同じ材料になる
  while (rounds.length < (options.dryRun ? 1 : MAX_ROUNDS)) {
    const round = await curateOnce(options);
    if (!round) break;
    rounds.push(round);
    options.onRound?.(round);
  }
  return rounds;
}

async function curateOnce({ hub, runner, archiveDir, dryRun }: CurateOptions): Promise<Round | null> {
  const [logs, threads] = await Promise.all([hub.unprocessedLogs(), hub.uncuratedThreads()]);
  if (logs.length === 0 && threads.length === 0) return null;
  if (!dryRun) await archive(archiveDir, logs);

  const material = buildMaterial(logs, threads);
  const [headings, pending] = await Promise.all([hub.headings(), hub.pending()]);
  const targets = await selectTargets(runner, headings, pending, material);
  const articles = new Map<string, Article>();
  for (const { slug, version } of targets) {
    if (version !== null) articles.set(slug, await hub.article(slug));
  }
  const { proposals, replaced } =
    targets.length > 0
      ? await propose(runner, targets, articles, pending, material)
      : { proposals: [], replaced: [] };

  if (!dryRun) {
    await hub.submit({
      proposals,
      processed_log_ids: material.log_ids,
      processed_thread_ids: material.thread_ids,
      replaced_proposal_ids: replaced,
    });
  }
  return { logs: material.log_ids.length, threads: material.thread_ids.length, proposals };
}
