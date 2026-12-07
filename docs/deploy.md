# デプロイとリリース

## 最初の準備（一度だけ）

1. Cloudflare の API トークン（Workers の編集）とアカウント ID を、GitHub の Environment「cloudflare-workers」の secret `CLOUDFLARE_API_TOKEN`・`CLOUDFLARE_ACCOUNT_ID` に入れる。
2. Worker の secret を入れる。

   ```bash
   cd apps/server
   openssl rand -base64 32 | pnpm exec wrangler secret put SOUIEBA_SECRET_KEY
   pnpm exec wrangler secret put RESEND_API_KEY
   pnpm exec wrangler secret put SOUIEBA_SIGNUP_ALLOWLIST   # 最初に登録する人のメールアドレス
   ```

3. Resend で送信元のドメインを確認し、`wrangler.toml` の `SOUIEBA_MAIL_FROM` をそのドメインのアドレスにする。
4. 公開 URL を変えるときは、`wrangler.toml` の `SOUIEBA_PUBLIC_URL` と `server.json` の `remotes` を一緒に変える（`scripts/check-version.mjs` が確かめる）。Passkey は公開 URL のホスト名に結びつくので、URL を変えると登録済みの Passkey は使えなくなる。

`SOUIEBA_SECRET_KEY` を変えると、Webhook の購読と MCP のセッションが使えなくなる（ホストは再接続すればよい）。

## デプロイ

main に apps/server か apps/web の変更が入ると、Server ワークフローが型・テスト・生成物を確かめ、Web 画面をビルドしてデプロイし、`/healthz`・Protected Resource Metadata・`/mcp` の 401・`/login` を確かめる。手で行うなら `pnpm deploy`。

## リリース

1. dev への PR で、`apps/server/package.json`・`apps/server/src/app.ts`・`apps/web/package.json`・`apps/web/src/mcp-app/bridge.ts`・`server.json` の版をそろえて上げる。
2. dev を main にマージし、デプロイが終わるのを待つ。
3. Actions の Release を main で実行する。動いているサーバの版を確かめ、タグと GitHub Release を作り、MCP Registry に `io.github.tetra-mix/souieba` を登録する（GitHub OIDC。登録済みの版なら飛ばす）。
