import { describe, expect, it } from "vitest";
import { redact } from "../src/redact.ts";

// 本物の鍵と間違われないよう、テストの中で組み立てる
const body = "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8";
const secrets: Record<string, string> = {
  openai: `sk-proj-${body}`,
  anthropic: `sk-ant-api03-${body}`,
  stripe: `sk_${"live"}_${body}`,
  github: `ghp_${body}`,
  githubFine: `github_pat_${body}`,
  gitlab: `glpat-${body}`,
  aws: `AKIA${"ABCDEFGH12345678"}`,
  google: `AIza${body.slice(0, 35)}`,
  slack: `xoxb-${body}`,
  npm: `npm_${body}`,
  huggingface: `hf_${body}`,
  own: `ach_${body}`,
  jwt: `eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NSJ9.${body}`,
};

describe("伏せ字", () => {
  it.each(Object.entries(secrets))("%s の鍵が、文章の中のどこにあっても残らない", (_, secret) => {
    for (const text of [secret, `これです:${secret}。`, `x = "${secret}"`, `(${secret})`, `\n${secret}\n`]) {
      expect(redact(text)).not.toContain(secret.slice(-16));
      expect(redact(text)).toContain("[REDACTED:");
    }
  });

  it("秘密鍵を、途中で切れていても丸ごと消す", () => {
    const key = (end: string) => `前\n-----BEGIN OPENSSH PRIVATE KEY-----\n${body}\n${body}\n${end}`;
    expect(redact(key("-----END OPENSSH PRIVATE KEY-----\n後"))).toBe("前\n[REDACTED:private-key]\n後");
    expect(redact(key(""))).toBe("前\n[REDACTED:private-key]");
  });

  it.each([
    ["DB_PASSWORD=hunter2", "DB_PASSWORD=[REDACTED:secret]"],
    ["password: hunter2", "password: [REDACTED:secret]"],
    ['{"apiKey": "abcd1234efgh", "name": "x"}', '{"apiKey": "[REDACTED:secret]", "name": "x"}'],
    ["client_secret='abc def 123'", "client_secret='abc def 123'"],
    ["password='two words'", "password='[REDACTED:secret]'"],
    ["login --password hunter2 --user me", "login --password [REDACTED:secret] --user me"],
    ["export CF_API_TOKEN=abcd1234efgh5678", "export CF_API_TOKEN=[REDACTED:secret]"],
    ["Authorization: Bearer abcdef123456", "Authorization: Bearer [REDACTED:authorization]"],
    ["-H 'authorization: Basic dXNlcjpwYXNz'", "-H 'authorization: Basic [REDACTED:authorization]'"],
    ["Cookie: a=1; session=xyz", "Cookie: [REDACTED:cookie]"],
    ["postgres://me:p4ss@db.example/x", "postgres://me:[REDACTED:password]@db.example/x"],
    ["password：Abc12345", "password：[REDACTED:secret]"],
    ["curl -u me:pass1234 https://x.example", "curl -u me:[REDACTED:password] https://x.example"],
    ["パスワードは hunter2 です", "パスワードは [REDACTED:password] です"],
    ["パスワード：「Abc!2345」", "パスワード：「[REDACTED:password]」"],
  ])("%s", (input, expected) => {
    expect(redact(input)).toBe(expected);
  });

  it.each([
    "function login(password: string, token: string | null) {}",
    "const token = await issueToken(db, input);",
    "const token = generateToken();",
    "password = process.env.DB_PASSWORD",
    "password: ${DB_PASSWORD}",
    "PWD=/home/me/project",
    "docker run -u 1000:1000 image",
    "max_tokens: 100000、tokens used: 7898",
    "tokenizer = 'trigram'",
    "tokenize='trigram'",
    "idempotency_key: thread-create-001",
    "トークンは5分に1回まで更新する",
    "パスワードは安全に保管してください",
    "https://example.com:8080/path?x=1 と user@example.com",
    "sk-learnを使う。task-list-with-a-very-long-hyphenated-name",
    "コミット 850b676abc、UUID 11111111-1111-4111-8111-111111111111",
  ])("秘密ではない文章は変えない: %s", (text) => {
    expect(redact(text)).toBe(text);
  });

  it("二度かけても変わらない", () => {
    const text = [...Object.values(secrets), "password=hunter2", "パスワードは hunter2", "Cookie: a=1", "Authorization: Bearer abcdef123456", "a://b:c@d"].join("\n");
    const once = redact(text);
    expect(redact(once)).toBe(once);
  });

  it("上限の20万文字でも、すぐに終わる", () => {
    const units = ["a", "-", "eyJ-", "password", "password=", "a://b:", "token ", "--token ", "-----BEGIN PRIVATE KEY-----", "sk-", "cookie:", "パスワードは", "bearer ", "\"'`"];
    for (const unit of units) {
      const text = unit.repeat(Math.ceil(200_000 / unit.length));
      const start = Date.now();
      redact(text);
      expect(Date.now() - start, unit).toBeLessThan(1_000);
    }
  });
});
