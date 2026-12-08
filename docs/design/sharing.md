# 共有設定と配信

## 共有設定

- 単位はプロジェクト（本人のもの）と会話（thread。プロジェクトに紐づく）。会話に設定がなければプロジェクトの設定を使う。
- ルール: `enabled`・`targets`（groups・groupProjects・persons）・`excludes`・`classifications`（progress・method・result・life）・`allowSensitive`。既定は `enabled: false`。
- 宛先の解決（`resolveRecipients`）: targets から人を集め、つながっていない人・グループにいない人・プロジェクトに参加していない人は「届かない」として除き、excludes を引き、同じ人は1回にまとめる。グループの方針（届けない分類）は、そのグループ経由の宛先と、つながっておらず同じグループにいるから届く個人の宛先に効く（共通のグループのどれか1つが許せば届く）。
- 保存は `revision` で楽観的に排他する。古い revision の保存は 409。

## 広げる・狭める

- 前後のルールの差分（`diffSettings`）で、オンにする・届く人が増える・内容が増える・機微を許す のどれかなら「広げる変更」。
- 広げる変更は pending_action（24時間で期限切れ、1人20件まで）にし、設定画面（Web、または AI ホストの中の MCP Apps の画面）から `souieba_app_decide` で本人が確定したときだけ適用する（2026-12-08 Ryouma 決定。設計書どおり MCP Apps でも確定できる）。
- モデル用のツール（visibility に model を含む）からは広げる変更を直接行わない。設定の変更と接続の承認は確認待ちにし、ブロック解除は `confirm_in_settings` で断る。設定画面専用のツール（visibility が app だけ）をモデルに見せないのはホストの役目で、サーバからは人が押したかを確かめられない。悪意のあるクライアントは自分で確定できるが、それは本人が OAuth で許可したクライアントに限られ、Web の画面と同じく接続を取り消せば止まる。
- モデル向けの `souieba_policy_propose` は、広げるかどうかに関わらず常に確認待ちにする。接続の承認をモデルに頼んだ場合も確認待ちになる。
- 狭める変更はすぐ適用する。

## 近況の配信

1. `souieba_context_create`: 会話の bindingId・本文（4〜280字）・分類・機微・idempotencyKey・期限（既定7日、最長30日）。1人1時間30件まで。
2. Safety Filter（[security.md](security.md)）を通す。止めたら理由を返し、何も届けない。
3. その時点の設定で宛先を決め、宛先ごとに delivery を作る。受け手向けの文面（`<souieba_context type="untrusted-data">…`）はこのとき作る。
4. Webhook を購読している受け手には `friend.context.available` を積む。

## 取得

- `souieba_context_get`: 未読の先頭1件（作成時刻、同じ時刻なら挿入順）を返し、5分間ほかのホストには渡さない（予約）。返す前に、送り手との接続・設定・期限をもう一度確かめ、届けてはいけなくなったものは取り消す。
- `souieba_context_ack`: 伝えたら呼ぶ。同じ近況はもう返らない。
- 撤回（`souieba_context_revoke`）すると本文を消し、未読の delivery を取り消す。

## 関連するコード

`apps/server/src/services/policy.ts`・`settings.ts`・`contexts.ts`・`groups.ts`・`projects.ts`・`connections.ts`
