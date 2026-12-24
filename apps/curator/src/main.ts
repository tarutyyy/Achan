import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { assertSubscriptionOnly, claudeRunner } from "./claude.ts";
import { curate, type Round } from "./curate.ts";
import { CuratorError, Hub } from "./hub.ts";
import { withLock } from "./lock.ts";
import { runAndReport } from "./report.ts";

type Config = { url: string; token: string; model?: string; data_dir?: string };

const { values } = parseArgs({ options: { "dry-run": { type: "boolean", default: false } } });
const dryRun = values["dry-run"];
const configPath = process.env.ACHAN_CURATOR_CONFIG ?? join(homedir(), ".config/agent-chan/curator.json");

function show(round: Round) {
  console.log(`ログ${round.logs}件、スレッド${round.threads}件から、提案${round.proposals.length}件`);
  for (const proposal of round.proposals) {
    console.log(`- ${proposal.action} ${proposal.target_slug}: ${proposal.rationale}`);
    if (dryRun && proposal.action !== "delete") console.log(`\n${proposal.title}\n${proposal.body_md}\n`);
  }
}

try {
  assertSubscriptionOnly(process.env);
  const config = JSON.parse(await readFile(configPath, "utf8")) as Config;
  const dataDir = config.data_dir ?? join(import.meta.dirname, "../../../data");
  const hub = new Hub(config);
  let expiresAt: number | null = null;
  const runner = claudeRunner({ model: config.model ?? "sonnet", onExpiry: (at) => (expiresAt = at) });
  const work = () => curate({ hub, runner, archiveDir: join(dataDir, "archive"), dryRun, onRound: show });

  const rounds = await withLock(join(dataDir, "curator.lock"), () =>
    dryRun
      ? work()
      : runAndReport(hub, work, () =>
          // 普段のログインは自動で更新されるので、期限が決まっているトークンのときだけ知らせる
          process.env.CLAUDE_CODE_OAUTH_TOKEN ? expiresAt : null,
        ),
  );
  if (rounds === null) console.log("ほかで編纂中のため、何もしませんでした");
  else if (rounds.length === 0) console.log("新しい材料はありませんでした");
} catch (error) {
  console.error(error instanceof CuratorError ? `${error.code}: ${error.message}` : error);
  process.exitCode = 1;
}
