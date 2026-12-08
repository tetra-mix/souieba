// サーバ・Web 画面・MCP Registry の server.json に書いたバージョンが揃っているか、x.y.z の形かを確かめる。
// リリースのワークフローでは、タグ（v3.0.0 など）とも比べる。
//   node scripts/check-version.mjs [タグ]
import { readFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
const json = (p) => JSON.parse(read(p));

const versions = {
  "apps/server/package.json": json("apps/server/package.json").version,
  "apps/server/src/app.ts": /export const VERSION = "([^"]+)"/.exec(read("apps/server/src/app.ts"))?.[1],
  "apps/web/package.json": json("apps/web/package.json").version,
  "apps/web/src/mcp-app/bridge.ts": /version: "(\d+\.\d+\.\d+)"/.exec(read("apps/web/src/mcp-app/bridge.ts"))?.[1],
  "server.json": json("server.json").version,
};
const tag = process.argv[2];
if (tag) versions[`タグ ${tag}`] = tag.replace(/^v/, "");

const expected = versions["apps/server/package.json"];
const wrong = Object.entries(versions).filter(([, v]) => v !== expected);
if (wrong.length > 0) {
  console.error(`バージョンが揃っていません（apps/server/package.json は ${expected}）:`);
  for (const [where, v] of wrong) console.error(`  ${where}: ${v ?? "（見つかりません）"}`);
  process.exit(1);
}
if (!/^\d+\.\d+\.\d+$/.test(expected)) {
  console.error(`バージョン「${expected}」が x.y.z の形ではありません`);
  process.exit(1);
}

// server.json の remote は wrangler.toml の公開 URL の /mcp
const publicUrl = /^SOUIEBA_PUBLIC_URL = "(.*)"/m.exec(read("apps/server/wrangler.toml"))?.[1];
const remote = json("server.json").remotes?.[0]?.url;
if (remote !== `${publicUrl}/mcp`) {
  console.error(`server.json の remotes の URL（${remote}）が wrangler.toml の公開 URL（${publicUrl}/mcp）と違います`);
  process.exit(1);
}
console.log(`バージョン ${expected}（${Object.keys(versions).join("、")}）`);
