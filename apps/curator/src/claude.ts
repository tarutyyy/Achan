import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { text } from "node:stream/consumers";
import { z } from "zod";
import { CuratorError } from "./hub.ts";

export type Request<T> = { system: string; input: string; schema: z.ZodType<T> };
/** 推論の担い手。ほかのAIに替えられるよう、形だけを決めておく。 */
export type Runner = <T>(request: Request<T>) => Promise<T>;

/** 契約の利用枠ではなく、従量課金や別の接続先が使われる設定。 */
const PAID_SETTINGS = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_USE_FOUNDRY",
];

export function assertSubscriptionOnly(env: NodeJS.ProcessEnv) {
  const found = PAID_SETTINGS.filter((name) => env[name]);
  const { ANTHROPIC_BASE_URL: url } = env;
  if (url && URL.parse(url)?.origin !== "https://api.anthropic.com") found.push("ANTHROPIC_BASE_URL");
  if (found.length > 0) {
    throw new CuratorError("API_KEY_SET", `従量課金を避けるため中止しました。${found.join("、")} を外してください`);
  }
}

const TIMEOUT_MS = 15 * 60_000;

const output = z.object({
  is_error: z.boolean(),
  structured_output: z.unknown().optional(),
  result: z.string().optional(),
  api_error_status: z.number().nullish(),
  credential_expires_at: z.string().nullish(),
});

export type ClaudeOptions = {
  model: string;
  command?: string;
  /** ログインの期限が分かったときに呼ぶ。 */
  onExpiry?: (at: number) => void;
};

/** Claude Codeを、道具・フック・MCP・記録をすべて外して呼び出す。 */
export function claudeRunner({ model, command = "claude", onExpiry }: ClaudeOptions): Runner {
  return async ({ system, input, schema }) => {
    assertSubscriptionOnly(process.env);
    const args = [
      "-p",
      "--safe-mode",
      "--strict-mcp-config",
      "--tools",
      "",
      "--no-session-persistence",
      "--model",
      model,
      "--output-format",
      "json",
      "--json-schema",
      // Claude Codeは、新しい形式(2020-12)の宣言を受け付けない
      JSON.stringify(z.toJSONSchema(schema, { target: "draft-7" })),
      "--system-prompt",
      system,
    ];
    const { stdout, stderr } = await run(command, args, input);

    const parsed = output.safeParse(parseJson(stdout));
    if (!parsed.success) {
      throw new CuratorError("CLAUDE_FAILED", `Claude Codeの返答を読めません: ${stderr.slice(0, 300)}`);
    }
    const { is_error, structured_output, result, api_error_status, credential_expires_at } = parsed.data;
    const expiry = Date.parse(credential_expires_at ?? "");
    if (expiry) onExpiry?.(expiry);
    if (is_error) throw toError(api_error_status, result ?? "");

    const answer = schema.safeParse(structured_output);
    if (!answer.success) throw new CuratorError("BAD_ANSWER", z.prettifyError(answer.error));
    return answer.data;
  };
}

function toError(status: number | null | undefined, message: string): CuratorError {
  const detail = message.slice(0, 200);
  if (status === 429 || /limit reached|usage limit|hit your .*limit/i.test(message)) {
    return new CuratorError("USAGE_LIMIT", `利用枠を使い切りました: ${detail}`);
  }
  if (status === 401 || status === 403 || /log ?in|authenticat|oauth/i.test(message)) {
    return new CuratorError("LOGIN_REQUIRED", `Claude Codeのログインが必要です: ${detail}`);
  }
  return new CuratorError("CLAUDE_FAILED", `Claude Codeが失敗しました: ${detail}`);
}

async function run(command: string, args: string[], input: string) {
  // 作業中のフォルダの設定やファイルに影響されないよう、関係のない場所で動かす
  const child = spawn(command, args, { cwd: tmpdir(), stdio: "pipe", timeout: TIMEOUT_MS });
  const failed = new Promise<never>((_, reject) =>
    child.once("error", () => reject(new CuratorError("CLAUDE_FAILED", "claudeを起動できません"))),
  );
  // 材料を読み終える前に終了しても、こちらまで落ちないようにする
  child.stdin.on("error", () => {});
  child.stdin.end(input);
  const [stdout, stderr] = await Promise.race([
    Promise.all([text(child.stdout), text(child.stderr)]),
    failed,
  ]);
  return { stdout, stderr };
}

function parseJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}
