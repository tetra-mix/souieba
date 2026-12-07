# 認証と認可

本人の確認（Web 画面）と、AI ホストへの委任（OAuth）を決める。

## アカウントと Passkey

- ログインは Passkey（WebAuthn）だけ。パスワードはない。RP ID は公開 URL のホスト名。
- メールは、新規登録と Passkey の復旧の本人確認にだけ使う。8桁の数字のコードを送り、10分有効、5回間違えると使えない。同じアドレスへの送信は15分に3回まで。
- 登録済みかどうかを応答から推測されないよう、応答は常に同じにし、メールの中身だけを変える（登録済みなら「登録済みです」のメール、未登録の復旧には何も送らない）。
- 確認が済むと、Passkey の登録へ進む状態（auth_flows）を作り、その ID を `__Host-souieba_flow` Cookie（15分、SameSite=Strict）に入れる。
- 復旧で新しい Passkey を作ると、既存の Passkey とセッションをすべて消す。
- 招待制（`SOUIEBA_REGISTRATION=invite`）では、使える招待コードがないと登録できない。`SOUIEBA_SIGNUP_ALLOWLIST` のアドレス（最初の運営者）だけは招待なしで登録できる。招待はコードを確かめるだけで、受け入れはログイン後に本人が押す。

## Web のセッション

- `__Host-souieba_session` Cookie（HttpOnly・Secure・SameSite=Lax、7日）。サーバにはハッシュだけを保存する。
- `/api/*` の状態を変える要求は、`Origin` が公開 URL と一致し、`Sec-Fetch-Site` が same-origin で、本文が JSON（DELETE を除く）のときだけ受け付ける（CSRF 対策）。
- アカウントの削除は、Passkey でログインしてから10分以内のセッションだけ。

## OAuth 2.1（認可サーバと Resource Server を同じ Worker で持つ）

| 項目 | 決まり |
|---|---|
| フロー | 認可コード + PKCE（S256 必須）。`resource` は MCP エンドポイント（RFC 8707）と一致すること |
| クライアント | Dynamic Client Registration（RFC 7591、公開クライアントのみ）、または Client ID Metadata Document（HTTPS の `client_id`。取得は公開ホストだけ、1日キャッシュ） |
| 同意 | `/oauth/authorize` は Web 画面（React）。要求の検証と認可コードの発行は `/api/oauth/check`・`/api/oauth/decide` でサーバが行う。本人は scope を外せる |
| トークン | 不透明なランダム値（`sat_`・`srt_`）で、ハッシュだけを保存。アクセス1時間、リフレッシュ30日 |
| ローテーション | リフレッシュのたびに入れ替える。使用済みのリフレッシュトークン・認可コードの再利用を検知したら、その系列（family）を全部失効する |
| 接続 | 同意ごとに agent_connection を作る。アカウントの画面から取り消すと、トークン・Webhook の購読も止まる |
| エラー | トークンがない・無効なら 401 と `WWW-Authenticate: Bearer resource_metadata=…`。scope 不足は 403 `insufficient_scope`（scope を足して認可し直す） |

## なぜこうしたか

- 一般の利用者が対象なので、パスワードを持たせない。メール OTP を毎回のログインに使わないのは、フィッシングに弱く、メールの遅延で使いにくいため。
- 認可サーバを外部（Better Auth など）に出さず DO の SQLite に持つのは、トークン・接続・失効を共有設定と同じトランザクションで扱えるため。

## 関連するコード

`apps/server/src/auth/web-auth.ts`・`oauth.ts`・`mail.ts`、`apps/server/src/app.ts`（`/api/*`・`/oauth/*`）、`apps/web/src/pages/`
