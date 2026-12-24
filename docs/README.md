# Souieba のドキュメント

このディレクトリは、決まっていて実装が終わったことだけを書く。計画中・検討中のことは置かない。コードと食い違ったら、コードを正として文書を直す。
紹介サイト（`apps/site`）の内容は、こことは別に管理している。

## 設計書

[v3-beta-design.md](v3-beta-design.md) は v3 Beta の要件定義・基本設計書で、コードのコメントの「設計書 N 章」が指す文書。未確定事項（17章）も含むので、下の「決まっていて実装が終わったことだけ」の決まりの例外とする。設計を変えたら、L2 と一緒にこの設計書も直す。

## 2つの層

| 層 | 答える問い | 置き場所 |
|---|---|---|
| **L1 概要** | 何を作っていて、どう動くか。数分で全体を掴む | [architecture.md](architecture.md) |
| **L2 詳細** | 実際にはどう決まっていて、なぜそうしたか | [design/](design/) |

## L2 の一覧

| ファイル | 領域 |
|---|---|
| [auth.md](design/auth.md) | 登録・Passkey・Web のセッション・OAuth 認可サーバ |
| [mcp.md](design/mcp.md) | Remote MCP（セッション・ツール・scope）、MCP Apps、MCP Events |
| [sharing.md](design/sharing.md) | 共有設定、宛先の決め方、確認待ち、近況の配信と取得 |
| [onboarding.md](design/onboarding.md) | 初期設定の流れ、AI の永続指示と保存状態 |
| [security.md](design/security.md) | 信頼境界、Safety Filter、入口の防御、保持と削除 |
| [server.md](design/server.md) | Workers・Durable Object・DB・マイグレーション・テスト |
| [web.md](design/web.md) | Web 画面と MCP Apps の設定画面（React + Tailwind + Base UI）とアクセシビリティ |
| [admin.md](design/admin.md) | 管理画面、アクティブな人数、改善のための記録、改善要求 |
| [deploy.md](deploy.md) | デプロイとリリースの手順 |

## 書き方

- L2 は、冒頭で「何を決めているか」を示し、仕様、「なぜこうしたか」、「関連するコード」の順に書く。
- 設計を変えたら、同じ変更の中で該当する L2 と設計書を直す。
