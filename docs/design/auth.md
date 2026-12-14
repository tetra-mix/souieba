# 認証と認可

本人の確認（Web 画面）と、AI ホストへの委任（OAuth）を決める。

## アカウントと Passkey

- ログインは Passkey（WebAuthn）だけ。パスワードはない。RP ID は公開 URL のホスト名。
- メールアドレスなどの連絡先は持たない。登録は「Passkey で始める」を押して Passkey を作るだけで、そのときアカウントができる（`POST /api/passkey/signup/options` → `POST /api/passkey/register/verify`）。表示名は任意で、決めなければ「名前未設定」にし、あとでアカウントの画面から変える。
- 途中の状態（作る予定のアカウント ID・WebAuthn のチャレンジ）は auth_flows に置き、その ID を `__Host-souieba_flow` Cookie（15分、SameSite=Strict）に入れる。
- Passkey は、この端末の認証器（Mac の Touch ID・iCloud キーチェーン、Windows Hello など）を先に勧める（WebAuthn の hints `client-device`）。ヒントなので、スマートフォンやセキュリティキーも選べる。
- 復旧の手段は持たない。Passkey をすべて失くすと、アカウントに戻れない。代わりに、同期される Passkey（iCloud キーチェーン・Google パスワードマネージャーなど）を勧め、ログイン中に別の端末の Passkey を足せるようにする（`POST /api/passkey/register/options`、ログインから10分以内）。同期されていない Passkey が1つだけのときは、アカウントの画面で追加を促す。
- 新規登録（`SOUIEBA_REGISTRATION`）は、`open`（既定。誰でも）・`invite`（招待コードがないと登録できない。ただし、まだ誰もいないときの最初の1人は除く）・`closed`（止める）。上限は `SOUIEBA_MAX_ACCOUNTS`。招待はコードを確かめるだけで、受け入れはログイン後に本人が押す。

## Web のセッション

- `__Host-souieba_session` Cookie（HttpOnly・Secure・SameSite=Lax、7日）。サーバにはハッシュだけを保存する。
- `/api/*` の状態を変える要求は、`Origin` が公開 URL と一致し、`Sec-Fetch-Site` が same-origin で、本文が JSON（DELETE を除く）のときだけ受け付ける（CSRF 対策）。
- アカウントの削除は、Passkey でログインしてから10分以内のセッションだけ。

## OAuth 2.1（認可サーバと Resource Server を同じ Worker で持つ）

| 項目 | 決まり |
|---|---|
| フロー | 認可コード + PKCE（S256 必須）。`resource` は MCP エンドポイント（RFC 8707）と一致すること |
| クライアント | Dynamic Client Registration（RFC 7591、公開クライアントのみ）、または Client ID Metadata Document（HTTPS の `client_id`。取得は公開ホストだけ、1日キャッシュ） |
| ホストの違いの吸収 | DCR で `client_secret_basic` などを求められても受け、`none` に置き換えて返す。CIMD は既定が `private_key_jwt` でも、対応する方式に `none` があれば受ける（ChatGPT）。トークン要求は form と JSON のどちらでも受け、Basic ヘッダの `client_id` も読む（秘密は見ない）。戻り先は https・ループバックの http・アプリ独自のスキーム（`cursor://…`、RFC 8252 7.1。`javascript:` などは断る）。リフレッシュで許可していない scope を送られても、断らずに除く。知らない scope（`openid` など）だけなら、省略と同じく全部を同意画面に出す |
| CORS | `/mcp`・`/oauth/*`・`/.well-known/*` は `Access-Control-Allow-Origin: *`（ブラウザの中で動くクライアントのため。Cookie は使わない）。`/api/*` には付けない |
| メタデータの置き場所 | `/.well-known/oauth-authorization-server` に加え、`…/oauth-authorization-server/mcp` でも返す。`/.well-known/openid-configuration` は JSON の 404（画面の HTML を返さない） |
| 同意 | `/oauth/authorize` は Web 画面（React）。要求の検証と認可コードの発行は `/api/oauth/check`・`/api/oauth/decide` でサーバが行う。本人は scope を外せる |
| トークン | 不透明なランダム値（`sat_`・`srt_`）で、ハッシュだけを保存。アクセス1時間、リフレッシュ30日 |
| ローテーション | リフレッシュのたびに入れ替える。使用済みのリフレッシュトークン・認可コードの再利用を検知したら、その系列（family）を全部失効する |
| 接続 | 同意ごとに agent_connection を作る。アカウントの画面から取り消すと、トークン・Webhook の購読も止まる |
| エラー | トークンがない・無効なら 401 と `WWW-Authenticate: Bearer resource_metadata=…`。scope 不足は 403 `insufficient_scope`（scope を足して認可し直す） |

## なぜこうしたか

- 一般の利用者が対象なので、パスワードを持たせない。v2 と同じく「アカウントを作る」手間をなくしたいので、メールの確認もやめた（送信元のドメインを用意する運用の手間もなくなる）。
- メールをやめた代わりに、Passkey を失くしたときの復旧はない。Passkey の多くは同期されるので、まずはそれで足りるとみる。足りなければ、復旧コードや、友だちによる承認を足す。
- 誰でも登録できるので、ボットの登録は、入口の IP ごとの回数制限・登録の上限で抑える。足りなければ Cloudflare Turnstile を足す。
- 認可サーバを外部（Better Auth など）に出さず DO の SQLite に持つのは、トークン・接続・失効を共有設定と同じトランザクションで扱えるため。

## 関連するコード

`apps/server/src/auth/web-auth.ts`・`oauth.ts`、`apps/server/src/app.ts`（`/api/*`・`/oauth/*`）、`apps/web/src/pages/`
