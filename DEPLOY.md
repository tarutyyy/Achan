# 公開の手順

コマンドは `nix develop` の中で、`apps/hub` に移動して実行する。

## 最初の公開（★2-A）

「オーナー」の付いた手順は、オーナー本人が行う。

1. **オーナー**: 公開先を決める。
   - 自分のドメインがCloudflareにある: `wrangler.jsonc` に `"routes": [{ "pattern": "<ホスト名>", "custom_domain": true }]` を加える
   - ない: `"workers_dev": true` にする（`https://agent-chan.<名前>.workers.dev`）。[SPEC.md](SPEC.md) §4.4も直す
2. **オーナー**: `pnpm wrangler login` で、D1も操作できる権限を許可する。
3. `pnpm wrangler d1 create agent-chan` を実行し、表示されたIDを `wrangler.jsonc` の `database_id` に書いてcommitする。
4. **オーナー**: CloudflareのZero Trustで、アプリケーション（Self-hosted）を作る。
   - 対象: 公開先のホスト名の全体（パスは空）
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

## 元に戻す

- プログラム: `pnpm wrangler rollback`
- データベース: `pnpm wrangler d1 time-travel restore agent-chan --timestamp <時刻>`。その時刻より後の記録は失われる。無料プランで戻せるのは7日前まで
- トークンが漏れたとき: `pnpm tokens list --remote` でIDを調べ、`pnpm tokens revoke <ID> --remote`
