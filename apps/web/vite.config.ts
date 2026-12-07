import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// 認証・招待・同意・アカウント・設定の画面（SPA）。Workers Static Assets から配信する（apps/server/wrangler.toml の [assets]）。
// Passkey と CSRF の検査は公開 URL のオリジンを前提にするので、手元でも pnpm build:web のあと wrangler dev（:8787）で確かめる
export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: { outDir: "dist", emptyOutDir: true, sourcemap: false },
});
