// 次に出す版を決め、--write なら版を書く5か所（check-version.mjs と同じ）を書き換える。
//   node scripts/next-version.mjs [auto|major|minor|patch] [--write]
// auto は、最新のタグ（v3.0.0 など）から HEAD までのコミット（マージの本文と PR のブランチ名を含む）を見て決める:
//   feat があれば2桁目（minor）、なければ3桁目（patch）を上げる。major は自動では上げない（手動実行で major を選ぶ）。
// 版のファイルがすでに最新のタグより新しい（上げたがまだリリースしていない）ときは、上げ直さずにその版を使う。
// 最新のタグから何もコミットがなく、auto のときは上げない（同じ版でデプロイし直す）。
// GitHub Actions では GITHUB_OUTPUT に version・changed（ファイルを書き換えたか）を書く。
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const write = args.includes("--write");
const level = args.find((a) => !a.startsWith("--")) ?? "auto";
if (!["auto", "major", "minor", "patch"].includes(level)) {
  console.error(`上げ方「${level}」は auto・major・minor・patch のどれかにしてください`);
  process.exit(1);
}

const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
const git = (...a) => execFileSync("git", a, { cwd: root, encoding: "utf8" }).trim();

const parse = (v) => {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(v);
  if (!m) throw new Error(`版「${v}」が x.y.z の形ではありません`);
  return m.slice(1).map(Number);
};
const cmp = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
const bump = ([x, y, z], l) => (l === "major" ? [x + 1, 0, 0] : l === "minor" ? [x, y + 1, 0] : [x, y, z + 1]);

const current = parse(JSON.parse(read("apps/server/package.json")).version);
const tag = git("tag", "--list", "v[0-9]*.[0-9]*.[0-9]*", "--sort=-v:refname").split("\n")[0] || null;
const released = tag ? parse(tag) : [0, 0, 0];

let next;
let reason;
if (cmp(current, released) > 0) {
  next = current;
  reason = `版のファイルがすでに ${tag ?? "タグ"} より新しいので、そのまま使う`;
} else {
  const log = tag ? git("log", "--format=%s%n%b", `${tag}..HEAD`) : git("log", "--format=%s%n%b");
  let l = level;
  if (l === "auto") {
    if (log === "") l = null;
    // コミットの件名・本文の先頭が feat、または PR のマージ（from <owner>/feat/...）
    else l = /^\s*feat(\([^)]*\))?!?:/m.test(log) || /\bfrom [\w.-]+\/feat\//.test(log) ? "minor" : "patch";
  }
  next = l ? bump(released, l) : released;
  reason = l ? `${tag ?? "最初の版"} から ${l} を上げる` : `${tag} から変更がないので上げない`;
}

const version = next.join(".");
const changed = cmp(next, current) !== 0;
if (write && changed) {
  const from = current.join(".");
  const edit = (p, re) => {
    const before = read(p);
    const after = before.replace(re, (m) => m.replace(from, version));
    if (after === before) throw new Error(`${p} の版（${from}）が見つかりません`);
    writeFileSync(new URL(p, root), after);
  };
  const esc = from.replaceAll(".", "\\.");
  edit("apps/server/package.json", new RegExp(`"version": "${esc}"`));
  edit("apps/web/package.json", new RegExp(`"version": "${esc}"`));
  edit("server.json", new RegExp(`"version": "${esc}"`));
  edit("apps/server/src/app.ts", new RegExp(`export const VERSION = "${esc}"`));
  edit("apps/web/src/mcp-app/bridge.ts", new RegExp(`version: "${esc}"`));
}

console.log(`${reason}: ${current.join(".")} → ${version}${write ? (changed ? "（書き換えた）" : "（書き換えなし）") : ""}`);
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `version=${version}\nchanged=${changed}\n`);
