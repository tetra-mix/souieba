# Souieba

あなたの AI が、友だちの AI に近況を伝えるための Remote MCP サービス。
AI が作業の節目に1〜2文の近況を送り、本人が許可した相手と内容だけをサーバが届け、友だちの AI が会話の中で「そういえば」と一言添えます。

- 紹介サイト: https://tetra-mix.github.io/souieba/
- MCP エンドポイント: `https://souieba.ryouma1128.workers.dev/mcp`（Streamable HTTP + OAuth 2.1）
- MCP Registry: `io.github.tetra-mix/souieba`
- 設計: [docs/architecture.md](docs/architecture.md)（読み方は [docs/README.md](docs/README.md)）

## 使う

1. 友だちから届いた招待リンクを開き、メールの確認コードと Passkey で登録する
2. Claude・ChatGPT などの AI ホストに、カスタムコネクタとして上の MCP エンドポイントを追加する
3. AI に「この会話を〇〇のプロジェクトにして」と頼み、設定画面で届ける相手と内容を選ぶ

くわしくは紹介サイトの[はじめかた](https://tetra-mix.github.io/souieba/guides/getting-started/)へ。

## 構成

```
apps/server   Cloudflare Workers + Hono + Durable Objects（SQLite）+ Drizzle。OAuth 認可サーバ、Passkey、Remote MCP、MCP Events、Web 画面の API
apps/web      React + Tailwind CSS + Base UI。登録・復旧・ログイン・招待・OAuth 同意・アカウント・共有の設定の画面（Vite でビルドし Workers Static Assets で配信）と、MCP Apps の設定画面
apps/site     紹介サイト（Astro Starlight、GitHub Pages）
server.json   MCP Registry に登録する内容
```

## 開発

Node.js 24 以上と pnpm が必要です。

```bash
pnpm install
pnpm typecheck        # サーバ・Worker・Web 画面の型
pnpm test             # 受け入れ条件のテスト（node:sqlite で Durable Object の SQLite を代用）
pnpm build:web        # Web 画面と MCP Apps の設定画面を apps/web/dist に作る
```

手元で動かすときは、Web 画面をビルドしてから Worker を起動します。

```bash
cp apps/server/.dev.vars.example apps/server/.dev.vars
# SOUIEBA_SECRET_KEY に openssl rand -base64 32 の出力、SOUIEBA_SIGNUP_ALLOWLIST に自分のメールアドレスを入れる
pnpm build:web
pnpm dev              # http://localhost:8787（確認コードのメールは送らず、Worker のログに出る）
```


スキーマ（`apps/server/src/db/schema.ts`）を変えたら `pnpm --filter @souieba/server db:generate --name <名前>`、`wrangler.toml` を変えたら `pnpm --filter @souieba/server cf-typegen` で生成物を作り直してコミットします（CI の `scripts/check-generated.sh` が確かめます）。

## デプロイとリリース

| ワークフロー | いつ | すること |
|---|---|---|
| CI | dev・main への PR と push | バージョンの揃い・型・テスト・生成物・Web 画面と Worker のビルド・サイトのビルド |
| Server | main への push（apps/server・apps/web） | Web 画面をビルドして Cloudflare Workers にデプロイし、`/healthz` と `/mcp` の 401 を確かめる |
| Release | 手動（main） | デプロイ済みの版を確かめ、タグと GitHub Release を作り、MCP Registry に登録する（GitHub OIDC） |
| Site | main への push（apps/site） | 紹介サイトを GitHub Pages に公開 |

最初のデプロイの準備（secret・Environment）は [docs/deploy.md](docs/deploy.md) にあります。

