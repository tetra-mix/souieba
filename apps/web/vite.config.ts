import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// 認証・招待・同意・アカウント・設定の画面（SPA）。Workers Static Assets から配信する（apps/server/wrangler.toml の [assets]）。
// 手元では wrangler dev（:8787）に API を回す
export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: { outDir: "dist", emptyOutDir: true, sourcemap: false },
  server: {
    proxy: {
      "/api": "http://localhost:8787",
      "/mcp": "http://localhost:8787",
      "/oauth/register": "http://localhost:8787",
      "/oauth/token": "http://localhost:8787",
      "/.well-known": "http://localhost:8787",
    },
  },
});
