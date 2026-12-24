/**
 * 保存や送信の前に、秘密の情報を `[REDACTED:<種類>]` に置き換える。
 * 決まった形のものしか見つけられないため、完全には防げない。
 * 同じ文章からは必ず同じ結果になり、二度かけても変わらない。
 */
export function redact(text: string): string {
  let result = text;
  for (const [pattern, replacement] of KNOWN_FORMATS) result = result.replace(pattern, replacement);
  result = result.replace(ASSIGNMENT, (all, name: string, separator: string, ...values: string[]) => {
    const [double, single, back, bare] = values;
    const value = double ?? single ?? back ?? bare ?? "";
    if (isHarmless(name, value, bare !== undefined)) return all;
    const quote = double !== undefined ? '"' : single !== undefined ? "'" : back !== undefined ? "`" : "";
    return `${name}${separator}${quote}${mark("secret")}${quote}`;
  });
  return result.replace(JAPANESE_PASSWORD, `$1${mark("password")}`);
}

const mark = (kind: string) => `[REDACTED:${kind}]`;
const NOT_DONE = String.raw`(?!\s|\[REDACTED:)`;

// 繰り返しに上限を付け、長い文章でも時間がかからないようにする
const KNOWN_FORMATS: [RegExp, string][] = [
  [
    /-----BEGIN [A-Z ]{0,30}PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z ]{0,30}PRIVATE KEY(?: BLOCK)?-----|$)/g,
    mark("private-key"),
  ],
  [/(?<![\w-])eyJ[\w-]{10,4000}\.[\w-]{10,8000}\.[\w-]{10,2000}/g, mark("jwt")],
  [
    new RegExp(
      String.raw`\b(?:${[
        String.raw`sk-(?=[\w-]{0,100}\d)[\w-]{20,300}`,
        String.raw`(?:sk|rk|pk)_(?:live|test)_\w{16,200}`,
        String.raw`whsec_\w{16,200}`,
        String.raw`gh[pousr]_\w{20,300}`,
        String.raw`github_pat_\w{20,300}`,
        String.raw`glpat-[\w-]{16,200}`,
        String.raw`(?:AKIA|ASIA)[A-Z0-9]{16}\b`,
        String.raw`AIza[\w-]{35}`,
        String.raw`ya29\.[\w-]{20,2000}`,
        String.raw`GOCSPX-[\w-]{20,100}`,
        String.raw`xox[abeoprs]-[\w-]{10,300}`,
        String.raw`npm_[A-Za-z0-9]{36}`,
        String.raw`pypi-[\w-]{40,500}`,
        String.raw`hf_[A-Za-z0-9]{20,100}`,
        String.raw`ach_[\w-]{20,100}`,
      ].join("|")})`,
      "g",
    ),
    mark("api-key"),
  ],
  [
    new RegExp(
      String.raw`(\bauthorization["']?\s{0,5}[:=]\s{0,5}["']?(?:(?:bearer|basic|token)\s{1,5})?)${NOT_DONE}(?!(?:bearer|basic|token)\s)[^\s"'\x60]{6,8000}`,
      "gi",
    ),
    `$1${mark("authorization")}`,
  ],
  [
    new RegExp(String.raw`(\bbearer\s{1,5})${NOT_DONE}(?=[\w.~+/-]{0,200}\d)[\w.~+/-]{16,8000}=*`, "gi"),
    `$1${mark("authorization")}`,
  ],
  [
    new RegExp(String.raw`(\b(?:set-)?cookie:\s{0,5})${NOT_DONE}[^\r\n"'\x60]{3,8000}`, "gi"),
    `$1${mark("cookie")}`,
  ],
  [
    new RegExp(String.raw`(\b[a-z][a-z0-9+.-]{1,20}://[^\s:/@]{0,200}:)${NOT_DONE}[^\s/@]{1,500}(?=@)`, "gi"),
    `$1${mark("password")}`,
  ],
  // curl -u 名前:パスワード。docker -u 1000:1000 のような番号は残す
  [
    new RegExp(String.raw`(\s(?:-u|--user)[ =]["']?[^\s:"']{1,100}:)${NOT_DONE}(?!\d+\b)[^\s"']{1,500}`, "g"),
    `$1${mark("password")}`,
  ],
];

const PASSWORD_NAME = String.raw`passw(?:or)?d|passphrase|passwd|pwd`;
const SECRET_NAME = String.raw`${PASSWORD_NAME}|secret|token(?!s|i)|api[_-]?key|access[_-]?key|private[_-]?key|credential`;

/** `DB_PASSWORD=値`、`"apiKey": "値"`、`--token 値` の形。 */
const ASSIGNMENT = new RegExp(
  String.raw`((?<![\w-])[\w.-]{0,60}?(?:${SECRET_NAME})[\w-]{0,30})` +
    String.raw`(["'\x60]?\s{0,5}(?::=|=>|[:=：＝])\s{0,5}|(?<=--[\w-]{1,90})\s{1,5})` +
    String.raw`(?:"([^"\r\n]{1,2000})"|'([^'\r\n]{1,2000})'|\x60([^\x60\r\n]{1,2000})\x60|([^\s"'\x60,;)}\]>]{1,2000}))`,
  "gi",
);
const JAPANESE_PASSWORD = new RegExp(
  String.raw`((?:パスワード|パスフレーズ|暗証番号|合言葉|秘密鍵|(?:API|アクセス)キー|トークン)\s{0,5}(?:[:：=＝]|は)\s{0,5}["'「\x60]?)` +
    String.raw`${NOT_DONE}(?=[!-~]{0,100}[\d!-/:-@])[!-&(-+.-_a-~-]{4,500}`,
  "gi",
);

const IS_PASSWORD = new RegExp(PASSWORD_NAME, "i");
const CODE_WORDS =
  /^(?:string|number|boolean|bool|str|int|any|unknown|never|void|null|undefined|none|nil|true|false|required|optional|text|bytes|secret|password|token)\b/i;

/** 型名、変数の参照、個数など、秘密ではないものは残す。 */
function isHarmless(name: string, value: string, isBare: boolean): boolean {
  if (value.startsWith("[REDACTED:") || /^[*.•x…]+$/i.test(value)) return true;
  if (/^(?:\$[\w({]|<|\{\{|%\w+%$)/.test(value)) return true;
  if (/pwd$/i.test(name) && value.startsWith("/")) return true;
  if (!IS_PASSWORD.test(name) && (/^[\d.]+$/.test(value) || value.length < 8)) return true;
  if (!isBare) return /\s/.test(value) && !IS_PASSWORD.test(name);
  if (CODE_WORDS.test(value) || /^(?:process\.|import\.|env\.|os\.|this\.|self\.|await$|new$)/.test(value)) return true;
  if (/^[A-Za-z_$][\w$.?]*[([]/.test(value)) return true;
  // 数字も記号もない語は、変数名や文章の一部とみなす
  return !IS_PASSWORD.test(name) && /^[A-Za-z_$][A-Za-z_$.]*$/.test(value);
}
