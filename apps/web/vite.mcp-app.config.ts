import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

// MCP Apps の設定画面。ホストのサンドボックスの iframe で動くので、JS・CSS を埋め込んだ1ファイルの HTML にする。
// サーバ（Durable Object）が Static Assets から読み、resources/read（ui://souieba/settings.html）で返す
export default defineConfig({
  plugins: [react(), tailwindcss(), viteSingleFile()],
  publicDir: false,
  build: {
    outDir: "dist/mcp-app",
    emptyOutDir: false,
    rollupOptions: { input: "settings.html" },
  },
});
