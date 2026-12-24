# Web 画面と設定画面

## 構成

- React 19 + Tailwind CSS v4 + Base UI（ヘッドレス）。Vite でビルドし、Workers Static Assets で配る。React はブラウザで動き、認証・認可・保存はすべてサーバの `/api/*` で行う。
- 画面: `/`・`/signup`・`/login`・`/invite`（コードは `#` の後ろ）・`/oauth/authorize`（同意）・`/start`（初期設定）・`/account`・`/settings`。
- 共有の設定（`src/settings/`、入口は `SettingsApp.tsx`。タブごとに `ProjectsPanel`・`FriendsPanel`・`GroupsPanel`・`HistoryPanel`、編集は `ScopeEditor`）は Web と MCP Apps で同じ部品を使い、サーバとのやりとりだけを切り替える（Web は `/api/app/call`、MCP Apps はホスト経由の `tools/call`）。
- 初期設定（`src/onboarding/`、入口は `OnboardingApp.tsx`）も Web（`/start`）と MCP Apps で同じ部品を使う。質問・選択肢・今どこかはサーバが返すので、画面は受け取った1画面を出して答えを送るだけ（[onboarding.md](onboarding.md)）。
- MCP Apps 用は `vite-plugin-singlefile` で JS・CSS を埋め込んだ1つの HTML にする（`dist/mcp-app/settings.html`・`onboarding.html`。1つずつ `--mode` で分けてビルドする）。

## デザイン

`apps/web/design-system/MASTER.md`。UI UX Pro Max のデータから「Accessible & Ethical + Minimalism & Swiss Style」と navy + trust blue を選んだ。色は意味の名前（`bg`・`fg`・`accent`…）のトークンで使い、ライトとダークは `light-dark()` で切り替える。

## アクセシビリティ

Base UI を選んだのは、ラベルの関連付け・フォーカス管理・キーボード操作を部品が持ち、見た目を自由に付けられるため。登録フォームと同意画面は、次をブラウザ（Playwright と仮想の Passkey）で確かめた。

- すべての欄に見えるラベルがある（Field.Label）。説明（Field.Description）とエラー（Field.Error）は欄に関連付く。
- 確認コード（OTPField）は1桁ずつの欄だが、全体が「確認コード（8桁）」のグループで、2桁目以降は「8桁のうち n 桁目」と読み上げる。貼り付けと `autocomplete="one-time-code"` に対応する。
- 手順が進むと、その段階の見出しにフォーカスを移す。画面を移ると h1 にフォーカスを移す。
- 同意画面の権限は「読むこと」「変えること」の fieldset のチェックボックスで、Tab で移り Space で切り替えられる。Enter で送信できる。
- エラーは `role="alert"`、結果は `role="status"` で読み上げる。取り消せない操作は AlertDialog（フォーカスの閉じ込め・Esc・戻り先）で確かめる。
- フォーカスリングは 3px、操作対象は 44px 以上、`prefers-reduced-motion` で動きを止める。

## 関連するコード

`apps/web/src/`、`apps/web/public/_headers`、`apps/web/vite.config.ts`・`vite.mcp-app.config.ts`
