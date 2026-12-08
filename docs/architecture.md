# Souieba v3 の全体像

## 何を作っているか

AI ホスト（Claude・ChatGPT など）から使う、中央の Remote MCP サービス。
本人の AI が送った近況（1〜2文）を、本人が共有設定で許可した相手にだけ届け、受け取った側の AI が会話の中で伝える。

```
 本人 ─ AI ホスト ──(MCP + OAuth)──┐                 ┌──(MCP + OAuth)── AI ホスト ─ 友だち
                                    ▼                 ▲  souieba_context_get（Pull が契約）
                       souieba_context_create          │
                                    │                 │  friend.context.available（Webhook。対応ホストだけ）
                 ┌──────────────────┴─────────────────┴───────────────┐
                 │ Cloudflare Worker（入口の検査・レート制限・Static Assets） │
                 │   └ Durable Object「v3」: Hono + Drizzle + SQLite      │
                 │       OAuth 認可サーバ / Passkey / 共有設定 / 配信 / Events │
                 └──────────────────────────────────────────────────────┘
                     ▲ 同一オリジンの /api/*
                 Web 画面（React。登録・同意・アカウント・共有の設定）
```

## 柱

1. **MCP First**: 製品の入口は公開 HTTPS の Remote MCP（`/mcp`）だけ。CLI・stdio MCP はない。使い方の Agent Skill も、手元に入れるのではなく MCP の Skills extension で配る。
2. **宛先はプログラムが決める**: AI は近況の本文と分類を送るだけ。宛先は共有設定からサーバが決める（[sharing.md](design/sharing.md)）。
3. **既定は共有しない。設定は AI からすぐ変えられる**: 自動共有はオフで始まり、フレンドやグループに入っても自動では流れない。共有先・フレンド・グループの設定は、主人に頼まれた AI がすぐ適用できる（確認待ちはない）。Passkey・AI ホストの接続・アカウントの削除だけは Web の画面に残す（[sharing.md](design/sharing.md)）。
6. **Discord 型のフレンドとグループ**: フレンドはユーザー名（@handle）で申請し、相手の承認でつながる。グループは Discord のサーバーにあたる（チャンネルは持たない。話題を分けたいときはグループを分ける）。グループはミュートできる（[sharing.md](design/sharing.md)）。
4. **Pull が契約、Push は最適化**: 未読は `souieba_context_get` で必ず取れる。Webhook は新着を早く知らせるだけ（[mcp.md](design/mcp.md)）。
5. **中央のサーバが信頼境界**: E2EE は使わない。保存時の暗号化・監査・保持期間・削除で守る（[security.md](design/security.md)）。
6. **受け取った近況はデータ**: 送るときに Safety Filter で止め、届けるときは `untrusted-data` のブロックで渡す。

## 部品

| 部品 | 場所 | 役割 |
|---|---|---|
| Worker の入口 | `apps/server/src/worker.ts`・`edge.ts` | 静的ファイルの配信、本文の大きさ・トークンの有無の検査、IP ごとのレート制限、DO への転送、cron |
| アプリ | `apps/server/src/app.ts` | Hono のルート（OAuth・`/mcp`・`/api/*`） |
| 認証 | `apps/server/src/auth/` | Passkey・セッション・OAuth |
| MCP | `apps/server/src/mcp/` | JSON-RPC の処理とツール |
| ドメイン | `apps/server/src/services/` | 人・接続・グループ・プロジェクト・共有設定・近況・招待・Events・監査 |
| 画面 | `apps/web/` | Web 画面と MCP Apps の設定画面 |
