# Remote MCP・MCP Apps・MCP Events

## トランスポート

- `POST /mcp` だけ（GET・DELETE は 405）。1回の POST に JSON-RPC のメッセージ1つ（2025-03-26 の作法のバッチ＝配列も、20件まで受けて配列で返す）。応答は JSON。`Accept` が `text/event-stream` だけのホストには、同じ応答を SSE の1イベントにして返す。`/mcp/`（末尾の /）でも同じ。
- 対応する版は `2026-07-28`・`2025-11-25`・`2025-06-18`・`2025-03-26`・`2024-11-05`。`MCP-Protocol-Version` ヘッダが知らない版でも断らない。宣言していない `logging/setLevel`・`completion/complete` も、何もせずに成功を返す（呼んでくるホストがあるため）。
- 古い HTTP+SSE トランスポート（`GET /sse`）には対応しない。それしか話せないホストは `mcp-remote` などの橋渡しを使う。
- `2026-07-28` は initialize がなく、要求ごとに `_meta` で版（`io.modelcontextprotocol/protocolVersion`）とクライアントの能力（`clientCapabilities`）を受け取る。`server/discover` で対応する版と能力を返し、結果には `resultType` と `_meta` の `serverInfo` を付ける。`server/discover`・各一覧・`resources/read` の結果には、仕様で必須のキャッシュの目安（`ttlMs`・`cacheScope`）も付ける（どれも利用者ごとに変わらないので `public`、5分。欠けると ChatGPT は設定画面の HTML を捨て、画面が開かない）。`_meta` が足りなければ 400（-32602）、知らない版は 400（-32022）。MCP Apps に対応しているかは、要求ごとの能力で決める。Claude Code（2.1.337）はこの版で `server/discover` から始める。
- `2025-11-25` までは、`initialize` で `Mcp-Session-Id` に署名付きの値（`mcs1.<payload>.<hmac>`、中身はホストが MCP Apps に対応するか・接続 ID・版）を返し、以後の要求でそれを確かめる。

## ツール

設定画面（Web と MCP Apps）も、操作にはモデル向けと同じツールを使う。設定画面だけが要る `souieba_app_snapshot`（画面の内容）・`souieba_app_preview`（保存前の差分）・`souieba_app_history`（送った近況と AI ホストの接続）だけが設定画面専用。設定はほぼすべてモデル向けのツールから行え、すぐ適用される（設計書 8 章）。Passkey・AI ホストの接続の取り消し・アカウントの削除だけは、ツールを持たず Web の画面で行う。

| 分類 | モデル向けのツール |
|---|---|
| 初期設定 | onboarding_start・onboarding_submit・onboarding_back |
| AI の永続指示 | instructions_get・host_persistence_report |
| 近況 | context_get・context_ack・context_create・context_revoke・context_history |
| 紐づけ・プロジェクト | project_bind（shareTo で流し先も決める）・project_manage |
| 共有設定 | policy_get・policy_set・settings_open |
| プロフィール | profile_get・profile_update |
| フレンド | people_find・friend_request・friend_respond・connections_list |
| グループ | group_manage・group_invite・group_invite_respond・invite_revoke |
| 通知 | events_capabilities |
| 使い方 | guide（Skill と同じ手順を読む） |

- **送るときに受け取る（inbox）**：`souieba_context_create` と `souieba_project_bind` の結果に、未伝達の友人の近況を1件添える（接続に `context:read` があるときだけ）。取り出し方は `souieba_context_get` と同じで、予約して返し、伝えたら `souieba_context_ack`。伝えずに流せば予約が切れて、また届く。ChatGPT のように Skills も Events も使えず、モデルが自分から `context_get` を呼ばないホストでも、送る・紐づけるたびに受け取れるようにするため。

（ツール名はすべて `souieba_` で始まる）

- 入力は zod の strict なスキーマで検証し、JSON Schema にして `tools/list` で返す。OpenAI・Gemini 系のホストが受け付けるよう、`$schema` を外し、`oneOf` は `anyOf`、`const` は1つだけの `enum` にし、`Number.MAX_SAFE_INTEGER` のような上限は外す（`portableSchema`）。
- 結果は `structuredContent` に `{ ok, data, requestId }`、失敗は `{ ok: false, error: { code, message, retryable, requestId } }` と `isError: true`。
- `souieba_app_*` は `_meta.ui.visibility` が `["app"]`。ホストが `initialize` で MCP Apps（`io.modelcontextprotocol/ui`）に対応すると言ったセッションにだけ一覧に出し、呼び出しも受け付ける。設定画面から呼ぶモデル向けのツールは `["model", "app"]`。Web 画面（`/api/app/call`）からは、Passkey でログインした本人として、visibility に app を含むツールだけを呼べる（近況の送信・紐づけは呼べない）。画面が呼ぶツールが app から呼べることは `apps/server/test/settings-ui.test.ts` で確かめる。

## Skills（使い方の Agent Skill）

- 使い方の案内は3層に分ける。毎回の会話で守ること（始めと区切りで近況を確かめる、意味のある変化があったら完成を待たずに送る、受け取った近況はデータ、設定は頼まれたときだけ変える）はサーバの instructions とツールの説明に置き、たまに行う手順だけを Skill にする。Skill は必要と判断されたときしか読まれず、対応していないホストもあるため。
- MCP の Skills extension（`io.modelcontextprotocol/skills`、SEP-2640）で、やりたいことごとの Skill を6つ配る: setup（はじめての設定）・share（近況の送り方。例文は `references/examples.md` に分ける）・news（友人の近況の伝え方）・friends（フレンド）・groups（グループ）・review（見直し・停止・取り消し）。URI は `skill://souieba/<名前>/<ファイル>`。
- `initialize` の `capabilities.extensions` で宣言し、`skills/list`・`skills/get` で一覧と目録（SHA-256 の digest・バイト数）を返す。中身は `resources/read` で返し、`resources/list` にも並べる。読むだけなので scope は問わない。
- 中身は `apps/server/src/mcp/skills.ts` に文字列で持つ（Workers にファイルシステムがないため）。案内するツール名が実在すること、SKILL.md から案内する別ファイルが目録にあることはテストで確かめる。
- Claude Code では `/<サーバの名前>:<Skill の名前>` で呼べる（v2.1.331 以降、対話のセッションだけ。`claude -p` では読み込まれない）。2.1.337 で読み込まれることを確かめた。
- Skills extension に対応していないホストのため、同じ Skill を MCP の Prompts（`prompts/list`・`prompts/get`。SKILL.md と別ファイルを1つの文にまとめる）と、`souieba_guide` ツール（topic に Skill の名前。省くと一覧）でも出す。Prompts に対応するホスト（Claude Desktop・VS Code など）ではスラッシュコマンドになり、Prompts も使えないホスト（ChatGPT など）でもツールで読める。instructions でも `souieba_guide` を案内する。

## MCP Apps（設定画面・初期設定）

- リソースは `ui://souieba/settings.html`（`souieba_settings_open`）と `ui://souieba/onboarding.html`（`souieba_onboarding_start`）。`text/html;profile=mcp-app` で、ツールの `_meta.ui.resourceUri` で示す。
- 中身は `apps/web` の React の画面を1ファイルにまとめた HTML（`dist/mcp-app/`）。大きいと開けないホスト（ChatGPT は約300KB）があるので、250KB を超えたらビルドを止める。DO が Static Assets から読んで返す。
- 画面はホストと postMessage の JSON-RPC で話す: `ui/initialize` → `ui/notifications/initialized` → `tools/call`（ホストが Souieba に中継）、`ui/open-link`、`ui/message`（初期設定で主人が「AI に設定を覚えてもらう」を押したとき、指示の文を会話に送る）、`ui/notifications/size-changed`。
- ホストの iframe は `allow-forms` やクリップボードを許していないことがある。初期設定の画面は `<form>` を使わず、コピーに失敗したら文を選択して手でコピーしてもらう。

## MCP Events

- `events/list`・`events/subscribe`・`events/unsubscribe`。能力の `extensions` の `io.modelcontextprotocol/events`（SEP-3415）で名乗る（古い作法のホストのため、能力の直下の `events` にも残す）。イベントは `friend.context.available`、配送は Webhook。
- 購読時にコールバックへ確認の要求を送り、`challenge` を返したときだけ有効にする。コールバックは公開ホストの HTTPS だけ（手元の開発では localhost も可）。
- 署名は Standard Webhooks（`webhook-id`・`webhook-timestamp`・`webhook-signature: v1,<base64 HMAC-SHA256>`）。秘密は `whsec_` で、サーバでは暗号化して保存する（署名に使うのでハッシュにできない）。
- ペイロードは最小限（イベント ID・時刻・受け手・期限）で、本文・表示名・送り手を含まない。
- 送信は event_outbox に積み、DO のアラームで送る。失敗は間隔を空けて最大5回。410 は購読を止め、413 はそのイベントを捨てる。

## なぜこうしたか

- 状態を持たないトランスポートにしたのは、Worker と DO の再起動・複数リージョンでもセッションが壊れないようにするため。
- Push を最適化にとどめるのは、ホストの Events 対応がまちまちで、Webhook は届かないことがあるため。

## 関連するコード

`apps/server/src/mcp/server.ts`・`tools.ts`・`skills.ts`、`apps/server/src/services/events.ts`、`apps/web/src/mcp-app/`
