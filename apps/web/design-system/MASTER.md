# Souieba Design System（MASTER）

UI UX Pro Max スキルのデータ（products / ui-reasoning / colors / styles / ux-guidelines）から選んだ、Web 画面（apps/web）・MCP Apps の設定画面・紹介サイト（apps/site）の共通の方針。
ページごとの上書きが要るときは `pages/<ページ名>.md` を足す。

## 方針

- パターン: Minimal & Direct（登録・同意・設定は1画面1目的。主な操作は1つ）
- スタイル: Accessible & Ethical + Minimalism & Swiss Style
  - 3px のフォーカスリング、44px 以上の操作対象、見出しの階層、装飾を足さない
  - 何がサーバに見え、誰に届くかを画面で先に示す（同意・共有範囲の拡大は差分を見せてから確定）
- 避けるもの（anti-patterns）: AI らしい紫・ピンクのグラデーション、動きの多い演出、低コントラスト、プレースホルダだけのラベル、絵文字のアイコン

## 色（意味の名前で使う）

| トークン | ライト | ダーク | 用途 |
|---|---|---|---|
| bg | #F8FAFC | #020617 | 背景 |
| surface | #FFFFFF | #0B1220 | カード |
| fg | #020617 | #F8FAFC | 本文（7:1 以上） |
| muted | #475569 | #A3B1C6 | 補足（4.5:1 以上） |
| line | #E2E8F0 | #263042 | 罫線 |
| primary | #0F172A | #F8FAFC | 主ボタン |
| accent | #0369A1 | #7DD3FC | リンク・フォーカス |
| danger | #B91C1C | #FCA5A5 | 削除・拒否 |

元データ: colors.csv「B2B Service」「Government/Public Service」（navy + trust blue）。

## 文字

- 日本語が主なので、Web 画面はシステムフォント（Hiragino Sans / Noto Sans JP / Yu Gothic UI）。外部フォントは読み込まない（CSP を `font-src 'self'` に保つ）
- 紹介サイトは既存の Geist + Noto Sans JP（自前配信）
- 本文 16px・行間 1.7。12px 未満の本文は使わない

## 動き

- 状態の変化は 150〜200ms のフェードと色だけ。`prefers-reduced-motion` では止める
- レイアウトがずれる変化（幅・高さのアニメーション）は使わない

## フォームとフィードバック

- ラベルは常に見える位置に置く（Base UI の Field.Label）。説明は Field.Description、エラーは欄のすぐ下（Field.Error）と `aria-live`
- 送信中はボタンを無効にして「確認しています…」と言葉で示す
- 取り消せない操作（アカウント削除・接続の取り消し）は AlertDialog で確かめる
