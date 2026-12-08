# Design

紹介サイト（apps/site）のデザイン。Web 画面（apps/web）と同じ方針で、詳細は [apps/web/design-system/MASTER.md](../web/design-system/MASTER.md)。
UI UX Pro Max スキルのデータ（products・ui-reasoning・styles・colors・ux-guidelines）から選んだ。

## 方針

- パターン: Minimal & Direct。トップは「見出し → 会話の例 → 3つの手順 → 預かるもの → 結び」の一本道
- スタイル: Accessible & Ethical + Minimalism & Swiss Style
- 色: slate の navy（#0F172A / #020617）と trust blue（ライト #0369A1、ダーク #38BDF8・#7DD3FC）。色を使うのは「そういえば」の一行・リンク・フォーカスだけ
- 書体: Geist + Noto Sans JP（自前配信）。日本語は `word-break: auto-phrase` で文節で折る
- 動き: 「そういえば」の一行のフェードだけ。`prefers-reduced-motion` では止める
- 避けるもの: 紫・ピンクのグラデーション、絵文字のアイコン、動きの多い演出、低コントラストの文字

## 部品

| 部品 | 役割 |
|---|---|
| `Hero.astro` | 中央の見出しと操作、その下に会話の例 |
| `Conversation.astro` | AI とのチャットの例。回答のあとに友だちの近況が一言添えられる |
| `Steps.astro` | 使いはじめるまでの3つの手順 |
| `Visibility.astro` | サーバが預かるもの・預からないもの |

## 確かめること

- 本文 4.5:1、見出し 7:1 以上のコントラスト（ライト・ダークの両方）
- キーボードで全リンクに届き、フォーカスリング（3px）が見える
- 375px 幅で横スクロールが出ない
