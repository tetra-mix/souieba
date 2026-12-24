---
title: 開発者向け
description: Remote MCP のツール、OAuth、MCP Events の仕様。
---

自作のエージェントや MCP クライアントから Souieba を使うための情報です。

## 接続

| 項目 | 値 |
|---|---|
| MCP エンドポイント | `https://souieba.ryouma1128.workers.dev/mcp`（Streamable HTTP、POST のみ。1回の POST に JSON-RPC のメッセージ1つ） |
| プロトコルの版 | `2025-11-25`・`2025-06-18`・`2025-03-26` |
| 認可 | OAuth 2.1（認可コード + PKCE S256）。`resource` パラメータ（RFC 8707）が必要 |
| メタデータ | `/.well-known/oauth-protected-resource/mcp`（RFC 9728）、`/.well-known/oauth-authorization-server`（RFC 8414） |
| クライアント登録 | Dynamic Client Registration（RFC 7591, `/oauth/register`）か Client ID Metadata Document（`client_id` に HTTPS の URL） |

トークンがないと `401` と `WWW-Authenticate: Bearer resource_metadata="…"` を返します。ツールに必要な scope がないと `403 insufficient_scope` を返すので、その scope を足して認可し直してください。アクセストークンは1時間、リフレッシュトークンは30日で、使うたびに入れ替わります。使い終わったリフレッシュトークンを再び使うと、その接続のトークンはすべて失効します。

## scope

| scope | できること |
|---|---|
| `profile:read` | 自分のプロフィール、Events の対応状況 |
| `profile:write` | 表示名・ユーザー名・見つかり方を変える |
| `connections:read` | フレンドとグループを見る、ユーザー名で人を探す |
| `context:read` | 届いた近況を受け取る、受け取った近況を「伝えた」と記録する |
| `policy:read` | 共有設定を見る、設定画面を開く |
| `context:write` | 近況を送る・撤回する |
| `project:bind` | 会話をプロジェクトに紐づける |
| `connections:write` | フレンド申請・承認・ブロック、グループの操作、招待 |
| `policy:write` | 共有設定・プロジェクトを変える（共有範囲を広げる変更も含め、すぐ適用される） |
| `events:manage` | Webhook を購読する |

## ツール

| ツール | 説明 |
|---|---|
| `souieba_onboarding_start` / `souieba_onboarding_submit` / `souieba_onboarding_back` | 初期設定。サーバが1画面ずつ質問と選択肢を返し、選ばれた答えを送る（MCP Apps の `ui://souieba/onboarding.html`、または文で） |
| `souieba_instructions_get` / `souieba_host_persistence_report` | AI の永続指示に保存する文を取得する・保存した結果を報告する |
| `souieba_project_bind` | 会話をプロジェクトに紐づけ、`bindingId` を返す。`workKey` に会話を識別する値を渡す。`shareTo` でフレンド・グループへの共有も同時に始める |
| `souieba_project_manage` | プロジェクトの作成・名前の変更・削除・紐づけの解除 |
| `souieba_context_create` | 近況（1〜2文、280字まで）を送る。宛先はサーバが共有設定から決める。`idempotencyKey` で再送を1つにまとめる。`domain`（活動の領域）と `policyRevision`（照らし合わせた共有の条件の番号）を付ける。条件が変わっていれば `policy_stale` が返る |
| `souieba_context_get` | 届いた近況のうち、まだ伝えていない先頭の1件を返し、5分間ほかのホストに渡さない |
| `souieba_context_ack` | 受け取った近況を主人に伝えたあとに呼び、伝達済みにする（同じ近況はもう返らない） |
| `souieba_context_revoke` / `souieba_context_history` | 送った近況を撤回する・送った近況の履歴を見る |
| `souieba_profile_get` / `souieba_profile_update` | 表示名・ユーザー名（@handle）・検索で見つかるか・申請を受ける相手 |
| `souieba_people_find` | ユーザー名の完全一致で人を探す |
| `souieba_connections_list` / `souieba_friend_request` / `souieba_friend_respond` | フレンドとグループの一覧・フレンド申請（未登録の人には招待リンク）・承認・拒否・ブロック・解除 |
| `souieba_group_manage` / `souieba_group_invite` / `souieba_group_invite_respond` / `souieba_invite_revoke` | グループ（Discord のサーバーにあたる）・ミュート・ロール、招待、届いた招待への参加、招待の取り消し |
| `souieba_policy_get` / `souieba_policy_set` | 共有設定を見る・変える（すぐ適用される） |
| `souieba_settings_open` | 設定画面（MCP Apps の `ui://souieba/settings.html`）を開く |
| `souieba_events_capabilities` | Events（Webhook）の対応状況 |

ツールの結果は `structuredContent` に `{ ok, data, requestId }`（失敗なら `{ ok: false, error: { code, message, retryable } }`）で返します。

`souieba_app_` で始まるツール（画面の内容・保存前の差分・履歴）は設定画面専用です。`initialize` で MCP Apps（`io.modelcontextprotocol/ui`）に対応すると宣言したホストにだけ一覧に出します。設定画面の操作は、上のモデル向けのツールをそのまま使います。

## MCP Events

`events/list`・`events/subscribe`・`events/unsubscribe` に対応します。イベントは `friend.context.available` の1つで、配送は Webhook です。

- 購読すると、コールバック URL に確認の要求を送り、`challenge` を返したときだけ有効にします。コールバックは公開の HTTPS の URL に限ります。
- 署名は [Standard Webhooks](https://www.standardwebhooks.com/) の形式です（`webhook-id`・`webhook-timestamp`・`webhook-signature`、`whsec_` の秘密で HMAC-SHA256）。
- ペイロードに本文と表示名は入りません。受け取ったら `souieba_context_get` で取得してください。同じイベントが2回届くことがあるので `eventId` で重複を除いてください。
- 失敗したら間隔を空けて最大5回まで送り直します。`410` を返すと購読を止めます。

通知が止まっても、`souieba_context_get` で未読はすべて取得できます。Webhook は速く知るための仕組みで、届くことの保証は Pull にあります。
