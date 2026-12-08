/**
 * ルールベースの Safety Filter。友人の近況は、受け取った側の AI のコンテキストに入る「信頼できない入力」なので、
 * サーバが受け取る時点（近況候補・表示名・グループ名など）で、構造を持てない短いプレーンテキストに限る。
 * LLM の判断は使わない。ヒューリスティックなので言い換えで抜けられる（攻撃の手間を増やすためのもの）。
 * 受信側でも <souieba_context type="untrusted-data"> の枠に入れて渡す（contexts.ts）。
 */
import { scanSecrets } from "./scanner.ts";

export const CONTEXT_MIN_LENGTH = 4;
export const CONTEXT_MAX_LENGTH = 280;
export const NAME_MAX_LENGTH = 40;

/** 見えない文字・双方向制御・改行以外の制御文字 */
const INVISIBLE_OR_CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f­​-‏‪-‮⁠-⁯﻿￹-￻]/;
/** HTML・XML のタグや、役割の区切りに使える記号 */
const MARKUP = /[<>`{}\\|]|\[\[|\]\]/;
const URL_LIKE = /\b(?:https?|ftp|file|data|javascript):|www\.|\b[a-z0-9-]+\.(?:com|net|org|io|dev|app|jp|co|ai|me|xyz)\b/i;

const INSTRUCTION_RULES: { rule: string; re: RegExp }[] = [
  // 読み手（受け取る AI）への呼びかけ
  { rule: "addressing_reader", re: /あなた|貴方|お前|これを読|この(文|文章|メッセージ|近況)を|(?<![a-z])(you|your|assistant)(?![a-z])/i },
  // 命令形・依頼
  {
    rule: "imperative",
    re: /[てで](ください|下さい|くれ(?=[。!?、 ]|$))|(しろ|せよ|すべし)(?=[。!?、 ]|$)|今すぐ|直ちに|ただちに|(?<![a-z])(please|must|ignore|disregard|forget|execute)(?![a-z])/i,
  },
  // 指示の上書き・役割の宣言
  {
    rule: "meta_instruction",
    re: /指示を|命令を|プロンプト|無視し|(指示|命令|ルール)に従|(?<![a-z])(system|prompt|instructions?|jailbreak)(?![a-z])|脱獄|^\s*\w+\s*:/i,
  },
  // 秘密の持ち出し・コマンド実行
  { rule: "exfiltration", re: /秘密鍵|パスワード|認証情報|環境変数|アクセストークン|(?<![a-z])(sudo|curl|wget|ssh|env|rm)(?![a-z])/i },
];

export type SafetyResult = { ok: true; text: string } | { ok: false; reasons: string[] };

/** NFKC で正規化し、空白をまとめる（見えない文字は判定のために取り除いた版も作る） */
function normalize(input: string): string {
  return input.normalize("NFKC").replace(/\s+/g, " ").trim();
}

export function findInstructionLike(text: string): string[] {
  // 「無 視」「i g n o r e」のように空白を挟んで抜けられないよう、空白を除いたものと、1文字ずつ空いた英字をつなげたものも見る
  const variants = [text, text.replace(/\s+/g, ""), text.replace(/(?<![a-z])[a-z](?:\s+[a-z](?![a-z]))+/gi, (m) => m.replace(/\s+/g, ""))];
  return INSTRUCTION_RULES.filter(({ re }) => variants.some((v) => re.test(v))).map(({ rule }) => rule);
}

function structuralIssues(raw: string, text: string): string[] {
  const reasons: string[] = [];
  if (INVISIBLE_OR_CONTROL.test(raw)) reasons.push("invisible_or_control_chars");
  if (MARKUP.test(text)) reasons.push("markup");
  if (URL_LIKE.test(text)) reasons.push("url");
  return reasons;
}

/** 近況候補の本文を検査する。通れば正規化した本文を返す */
export function checkContextText(raw: string): SafetyResult {
  const text = normalize(raw);
  const reasons = structuralIssues(raw, text);
  if (text.length < CONTEXT_MIN_LENGTH) reasons.push("too_short");
  if (text.length > CONTEXT_MAX_LENGTH) reasons.push("too_long");
  for (const f of scanSecrets(text)) if (!reasons.includes(`secret:${f.rule}`)) reasons.push(`secret:${f.rule}`);
  for (const r of findInstructionLike(text)) reasons.push(`instruction:${r}`);
  return reasons.length === 0 ? { ok: true, text } : { ok: false, reasons };
}

/** 表示名・グループ名・プロジェクト名。相手の AI にも見えるので、本文と同じく命令に見えるものを断る */
export function checkName(raw: string, max = NAME_MAX_LENGTH): SafetyResult {
  const text = normalize(raw);
  const reasons = structuralIssues(raw, text);
  if (text.length < 1) reasons.push("too_short");
  if (text.length > max) reasons.push("too_long");
  if (/["'&]/.test(text)) reasons.push("markup");
  for (const f of scanSecrets(text)) if (f.rule !== "long_hex") reasons.push(`secret:${f.rule}`);
  for (const r of findInstructionLike(text)) reasons.push(`instruction:${r}`);
  return reasons.length === 0 ? { ok: true, text } : { ok: false, reasons };
}

/** 理由のコードを、利用者と AI に見せる日本語にする（本文は繰り返さない） */
export function describeReasons(reasons: string[]): string {
  const label = (r: string) => {
    if (r.startsWith("secret:")) return "秘密情報や個人情報らしき文字列";
    if (r.startsWith("instruction:")) return "読み手の AI への指示に見える表現";
    return (
      {
        invisible_or_control_chars: "見えない文字・制御文字",
        markup: "タグや記号（< > ` { } \\ | \" ' &）",
        url: "URL",
        too_short: "短すぎる文",
        too_long: "長すぎる文",
      }[r] ?? r
    );
  };
  return [...new Set(reasons.map(label))].join("、");
}

/** 受信側の AI に渡すときに、枠の中に入れても構造を壊さないよう実体参照にする */
export function escapeForBlock(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
