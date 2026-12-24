import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { type Plugin, defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

// MCP Apps の画面（設定・初期設定）。ホストのサンドボックスの iframe で動くので、JS・CSS を埋め込んだ1ファイルの HTML にする。
// サーバ（Durable Object）が Static Assets から読み、resources/read（ui://souieba/settings.html・onboarding.html）で返す。
// 1ファイルへの埋め込みは入力が1つのときだけできるので、--mode に画面の名前を渡して1つずつビルドする
const MAX_BYTES = 250_000;

/** 大きすぎる画面は、開けないホストがあっても気づけないので、ビルドを止める */
const limitSize: Plugin = {
  name: "limit-size",
  enforce: "post",
  writeBundle(_, bundle) {
    for (const f of Object.values(bundle)) {
      const size = f.type === "asset" ? Buffer.byteLength(f.source) : 0;
      if (size > MAX_BYTES) throw new Error(`${f.fileName} が大きすぎます（${size} バイト、上限 ${MAX_BYTES}）`);
    }
  },
};

export default defineConfig(({ mode }) => ({
  plugins: [react(), tailwindcss(), viteSingleFile(), limitSize],
  publicDir: false,
  // ChatGPT は大きな画面（300KB 前後〜）を開けないことがあるので、これらの画面だけ React を Preact（compat）に置き換えて小さくする
  // （約 380KB → 約 180KB）。Web の画面（vite.config.ts）は React のまま
  resolve: {
    alias: { react: "preact/compat", "react-dom/client": "preact/compat/client", "react-dom": "preact/compat", "react/jsx-runtime": "preact/jsx-runtime" },
  },
  build: {
    outDir: "dist/mcp-app",
    emptyOutDir: false,
    rollupOptions: { input: `${mode}.html` },
  },
}));
