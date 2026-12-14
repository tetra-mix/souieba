import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

// MCP Apps の設定画面。ホストのサンドボックスの iframe で動くので、JS・CSS を埋め込んだ1ファイルの HTML にする。
// サーバ（Durable Object）が Static Assets から読み、resources/read（ui://souieba/settings.html）で返す
export default defineConfig({
  plugins: [react(), tailwindcss(), viteSingleFile()],
  publicDir: false,
  // ChatGPT は大きな画面（300KB 前後〜）を開けないことがあるので、この画面だけ React を Preact（compat）に置き換えて小さくする
  // （約 380KB → 約 180KB）。Web の画面（vite.config.ts）は React のまま
  resolve: {
    alias: { react: "preact/compat", "react-dom/client": "preact/compat/client", "react-dom": "preact/compat", "react/jsx-runtime": "preact/jsx-runtime" },
  },
  build: {
    outDir: "dist/mcp-app",
    emptyOutDir: false,
    rollupOptions: { input: "settings.html" },
  },
});
