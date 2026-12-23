# 初期設定と、AI の永続指示

数回の選択で共有を始め、新しいチャットでも使い続けられるようにする。質問・選択肢・今どこかはサーバの状態機械（`services/onboarding.ts`）が持ち、MCP Apps・Web・テキストだけのホストで同じものを使う。

## 流れ

| だれ | 出す画面 |
|---|---|
| 招待リンクで登録した人・グループに招待されている人 | 内容 → 除外 → 確認 → AI に覚えてもらう |
| グループやフレンドがすでにある人 | （候補が複数なら相手 →）内容 → 除外 → 確認 → AI に覚えてもらう |
| だれともつながっていない人 | グループを作る → 内容 → 除外 → 確認 → AI に覚えてもらう |
| 設定済みで、この AI には覚えてもらっていない人 | AI に覚えてもらう だけ |

Web（`/start`）には AI ホストとの接続がないので、「AI に覚えてもらう」の画面はなく、終わりに指示の文を見せる。

- 答えは `onboarding_sessions` に貯めるだけで、確認の画面で主人が始めると選ぶまで、参加・グループ作成・共有は何も起きない。確定すると、参加（またはグループと招待リンクの作成）・既定のプロジェクト・共有設定を1つのトランザクションで適用する。
- 参加と共有は別の判断なので、招待のある人は確認の画面で「参加だけする」を選べる。
- session は接続ごとに1つ。最後の操作から24時間で切れる。別の接続・別の人からは操作できない（あることも知らせない）。
- 画面が進んだあとの古い回答は `onboarding_conflict`。同じ `idempotencyKey` の再送は1回だけ適用し、別の回答に使ったら `idempotency_mismatch`。
- やり直し（`restart`）は、今の共有先・言葉で書いた除外を消さない。
- 招待リンクは、session が残る間だけ同じものを返せるよう、暗号化して session に置く。

## AI の永続指示

- 保存する文は `services/instructions.ts` が今の設定から作る（ChatGPT のカスタム指示に入る1500字以内。ID や秘密は入れない）。文の型を変えたら `INSTRUCTION_VERSION` を上げる。
- 保存できたかは接続ごとに `host_persistence` に持つ。主人が「覚えてもらう」を選んだだけでは `pending` で、AI の報告（`souieba_host_persistence_report`）か、主人が画面で「保存できた」を押したときに変わる。共有設定の完了とは別に扱い、確かめられないうちは「新しいチャットでの自動利用は未確認です」と見せる。
- 版か policyRevision（[sharing.md](sharing.md)）が保存時より進んだら `updateRequired`。`souieba_context_get` などの結果の `notice` で、同じ版について一度だけ案内する。設定済みの人の新しい接続にも、一度だけ案内する。
- 指示が古いままでも共有は安全に保たれる。条件は送るときにサーバが毎回確かめる。

## 確かめていないこと

ChatGPT・Claude.ai・Claude Code の実機で、画面からの `ui/message` を受けて AI が指示を保存し、新しいチャットで自動で使うところまでは未検証。

## 関連するコード

`apps/server/src/services/onboarding.ts`・`instructions.ts`・`host-persistence.ts`、`apps/web/src/onboarding/`、`apps/web/src/mcp-app/onboarding.tsx`、テストは `apps/server/test/onboarding.test.ts`
