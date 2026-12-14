# サーバの構成

## 実行基盤

- Cloudflare Workers + Hono。データは Durable Object（`SouiebaInstance`、名前「v3」の1個）の SQLite に Drizzle で置く。
- Worker の入口（`worker.ts`）は、画面のパスを Static Assets に返し、`/mcp`・`/api/*`・`/oauth/*`・`/.well-known/*`・`/healthz` を検査してから DO に渡す。
- DO はアプリ（`createApp`）を1つ持ち、Webhook の送信はアラームで、保持期間の処理は cron（毎日 3:17 UTC）で行う。

## DB とマイグレーション

- スキーマは `apps/server/src/db/schema.ts`。`drizzle-kit generate` でマイグレーションを作り、`scripts/bundle-migrations.mjs` で `migrations.gen.ts` にまとめて Worker に同梱する。
- DO は起動時に未適用のマイグレーションを適用する。マイグレーションの表がないのに表がある DB（旧版）には適用しない。
- DO の SQLite は1つの文のバインド変数が100個までなので、`IN (...)` は `chunks()` で分ける。

## テスト

- `apps/server/test/flows.test.ts` が設計書の受け入れ条件を通しで確かめる。
- DO の SQLite の代わりに `node:sqlite`（`test/support/node-sqlite.ts`）を使い、バインド変数の上限も同じにする。
- Passkey はソフトウェアの認証器（`test/support/authenticator.ts`）、AI ホストは DCR から同意・トークン・`initialize` までを行う模擬クライアント（`test/support/harness.ts`）。

## 設定

| 名前 | 種類 | 内容 |
|---|---|---|
| `SOUIEBA_PUBLIC_URL` | var | 公開 URL（https。手元の開発だけ http://localhost） |
| `SOUIEBA_REGISTRATION` | var | `open`（既定）・`invite`・`closed` |
| `SOUIEBA_MAX_ACCOUNTS` | var | 登録の上限 |
| `SOUIEBA_SECRET_KEY` | secret | 32バイトの base64。Webhook の秘密の暗号化と MCP セッション ID の署名 |
| `SOUIEBA_ADMIN_ACCOUNT_IDS` | secret | 管理画面を使えるアカウントの ID（`acc_...`、カンマ区切り）。[admin.md](admin.md) |

## 関連するコード

`apps/server/src/worker.ts`・`app.ts`・`config.ts`・`db/`、`apps/server/wrangler.toml`
