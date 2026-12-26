# 公開の手順

コマンドは `nix develop` の中で、`apps/hub` に移動して実行する。

## 最初の公開（★2-A）

「オーナー」の付いた手順は、オーナー本人が行う。

1. 公開先は `https://achan.tarutyyy.boo` とする（2026-12-24決定、設定済み）。
2. **オーナー**: `pnpm wrangler login --scopes account:read user:read workers:write workers_scripts:write workers_routes:write d1:write zone:read` で、公開に必要な権限だけを許可する。
3. `pnpm wrangler d1 create agent-chan` を実行し、表示されたIDを `wrangler.jsonc` の `database_id` に書いてcommitする。（2026-12-24実施済み）
4. **オーナー**: CloudflareのZero Trustで、アプリケーション（Self-hosted）を作る。
   - 対象: `achan.tarutyyy.boo` の全体（パスは空）
   - ポリシー: Allow。条件は自分のメールアドレスだけ
   - Destinations → Public path overrides: `/mcp`、`/api/internal/*`、`/api/ingest/*`。この3つは固定トークンで守る
5. **オーナー**: 次の3つを `pnpm wrangler secret put <名前>` で登録する。
   - `ACCESS_TEAM_DOMAIN`: `<チーム名>.cloudflareaccess.com`（`https://` は付けない）
   - `ACCESS_AUD`: アプリケーションのAUDタグ（64文字）
   - `OWNER_EMAIL`: 自分のメールアドレス
6. `pnpm release` で公開する。
7. `pnpm tokens issue <AIの名前> agent --remote` で、AIごとにトークンを発行する。

3つの値が揃うまで、管理画面には誰も入れない。

### 確認すること

- 自分は画面を開ける。ログインしていないブラウザ（シークレットウィンドウ）では開けない
- `/mcp` は、トークンなしで `401`、正しいトークンで接続できる
- `/api/internal/x/y` は、トークンなしでログイン画面ではなく `401` になる

## 2回目から

`pnpm release` だけでよい。テスト、公開の予行、表の更新、公開の順に進み、どこかで失敗すれば止まる。

## 会話の自動記録（Claude Codeを使うPCごと）

開発環境（`nix develop`）の中で行う。

1. `pnpm tokens issue <PCの名前> ingest --remote` でトークンを発行し、`pnpm hook:install` の標準入力に渡す。
2. 記録したくない場所があれば、`~/.config/agent-chan/claude-code-hook.json` の `exclude_dirs` に絶対パスで書く。
3. 次の応答から記録が始まる。動いているかは、ログの画面の「最後の連絡」か、`~/.local/state/agent-chan/claude-code/last-run.json` で分かる。

### 会話の開始時に、Wikiの見出しを渡す

1. `pnpm tokens issue <PCの名前>-hook agent --remote` でトークンを発行し、`pnpm hook:install --wiki` の標準入力に渡す。記録用のトークンは送ることしかできないため、別に用意する。
2. フォルダ名と記事の名前の前半が違うプロジェクトは、`~/.config/agent-chan/claude-code-hook.json` に書く。例: `"wiki_prefixes": { "/home/me/Git/Achan": "agent-chan" }`
3. 次に始める会話から、承認済みの記事の見出しがClaudeに届く。

記録しない会話には、見出しも渡さない。その場だけ記録しないときは `ACHAN_SKIP=1 claude` で始める。やめるときは `pnpm hook:uninstall` のあと、トークンを失効させる。
フックを直したときは、もう一度 `pnpm hook:install` を実行する。

## チャットからの承認（使うAIごと）

1. `pnpm tokens issue <AIの名前> reviewer --remote` でトークンを発行する。普段の `agent` のトークンとは別に用意する。
2. 使うAIに、`achan-review` という名前で2つ目のMCPを足す。URLは同じ `https://achan.tarutyyy.boo/mcp` で、`Authorization: Bearer <発行したトークン>` を付ける。
3. 承認と却下のたびに確認が出るようにする。Claude Codeでは、`~/.claude/settings.json` の `permissions.ask` に `mcp__achan-review__review_approve` と `mcp__achan-review__review_reject` を書く。
4. 新しい会話で「承認待ちの提案を見せて」と頼む。

ブラウザ版とスマホでは、段階4のログインができるまで使えない。やめるときは、トークンを失効させる。

## 編纂係（1台だけ）

1. `pnpm tokens issue curator curator --remote` でトークンを発行し、`pnpm curator:install` の標準入力に渡す。
2. 画面のないサーバーでは、`claude setup-token` で作ったトークンを `~/.config/agent-chan/curator.env` に `CLAUDE_CODE_OAUTH_TOKEN=…` と書き、`chmod 600` にする。
3. `pnpm curator --dry-run` で、提案の内容だけを見る。
4. よければ `systemctl --user enable --now agent-chan-curator.timer` で、1日1回の実行を始める。ログインしていない間も動かすには `loginctl enable-linger` が必要。

結果は `journalctl --user -u agent-chan-curator` で見られる。失敗は管理画面にも出る。

## 元に戻す

- プログラム: `pnpm wrangler rollback`
- データベース: `pnpm wrangler d1 time-travel restore agent-chan --timestamp <時刻>`。その時刻より後の記録は失われる。無料プランで戻せるのは7日前まで
- トークンが漏れたとき: `pnpm tokens list --remote` でIDを調べ、`pnpm tokens revoke <ID> --remote`
