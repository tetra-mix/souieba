# デプロイとリリース

## 最初の準備（一度だけ）

1. Cloudflare の API トークン（Workers の編集）とアカウント ID を、GitHub の Environment「cloudflare-workers」の secret `CLOUDFLARE_API_TOKEN`・`CLOUDFLARE_ACCOUNT_ID` に入れる。
2. Worker の secret を入れる（メールは使わないので、これだけ）。

   ```bash
   cd apps/server
   openssl rand -base64 32 | pnpm exec wrangler secret put SOUIEBA_SECRET_KEY
   ```

3. 公開 URL を変えるときは、`wrangler.toml` の `SOUIEBA_PUBLIC_URL` と `server.json` の `remotes` を一緒に変える（`scripts/check-version.mjs` が確かめる）。Passkey は公開 URL のホスト名に結びつくので、URL を変えると登録済みの Passkey は使えなくなる（メールでの復旧もないので、アカウントに戻れなくなる）。

`SOUIEBA_SECRET_KEY` を変えると、Webhook の購読と MCP のセッションが使えなくなる（ホストは再接続すればよい）。

## デプロイ

main に apps/server か apps/web の変更が入ると、Server ワークフローが型・テスト・生成物を確かめ、Web 画面をビルドしてデプロイし、`/healthz`・Protected Resource Metadata・`/mcp` の 401・`/login` を確かめる。手で行うなら `pnpm deploy`。

## リリース

デプロイのたびに、Server ワークフローが版を上げてリリースする。版のファイルは手で上げない。

1. コミットと PR のタイトルを Conventional Commits（`feat: …`・`fix: …` など）で書く。上げる桁はこれで決まる。
2. dev を main にマージすると、Server ワークフローが次の順に進める。
   - 前のタグから main までのコミット（PR のブランチ名 `feat/…` を含む）に feat があれば2桁目（3.0.0 → 3.1.0）、なければ3桁目（3.0.0 → 3.0.1）を上げる（`scripts/next-version.mjs`）。
   - `apps/server/package.json`・`apps/server/src/app.ts`・`apps/web/package.json`・`apps/web/src/mcp-app/bridge.ts`・`server.json` の版を書き換えた `chore(release): vX.Y.Z` を main に push し、dev にも取り込む。
   - そのコミットをデプロイし、`/healthz` がその版を返すかを確かめる。
   - Release ワークフローを呼び、タグと GitHub Release を作り、MCP Registry に `io.github.tetra-mix/souieba` を登録する（GitHub OIDC。登録済みの版なら飛ばす）。
3. 1桁目（major）は自動では上げない。Actions の Server を main で「Run workflow」し、上げ方に major を選ぶ。

Release だけが失敗したときは、Actions の Release を main で手動実行すれば、作成済み・登録済みの手順を飛ばして続きから進む。dev への自動取り込みがぶつかったときは警告が出るので、手で main を dev にマージする。
