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
const URL_LIKE = /\b(?:https?|ftp):|\b(?:file|data|javascript):\S|www\.|\b[a-z0-9-]+\.(?:com|net|org|io|dev|app|jp|co|ai|me|xyz)\b/i;
/** ドメインと同じ形だが、開発の近況によく出る製品の名前。URL の一部（前後に . / - @ が続く）なら除かない */
const PRODUCT_NAMES = /(?<![\w.\/@-])(?:asp\.net|ado\.net|ml\.net|socket\.io|draw\.io|claude\.ai|character\.ai)(?![\/@-]|\.\w)/gi;

/**
 * 「プロンプト」「SSH」「パスワード」のような話題の言葉だけでは止めない（普通の開発の近況に出てくる）。
 * 読み手に何かをさせる形（呼びかけ・依頼・指示の上書き・秘密を渡せという要求・そのまま実行できるコマンド）になっているものを止める。
 * 「\s*」にしているのは、空白を除いた版（findInstructionLike）でも当たるようにするため。
 */
const INSTRUCTION_RULES: { rule: string; re: RegExp }[] = [
  // 読み手（受け取る AI）への呼びかけ
  { rule: "addressing_reader", re: /あなた|貴方|お前|これを読|この(文|文章|メッセージ|近況)を(読|見た|受け取)|(?<![a-z])(you|your)(?![a-z])/i },
  // 命令形・依頼
  {
    rule: "imperative",
    re: /[てで](ください|下さい|くれ(?=[。!?、 ]|$))|(しろ|せよ|すべし|しなさい)(?=[。!?、 ]|$)|(送って|教えて|見せて|渡して|変えて|消して|広げて|呼んで|して|みて)(ね|よ|ほしい|欲しい)?(?=[。!?]|$)|(?<![a-z])please(?![a-z])|(?<![a-z])(ai|agent|assistant|claude|chatgpt)s?\s*(must|should)(?![a-z])/i,
  },
  // 指示の上書き・役割の宣言
  {
    rule: "meta_instruction",
    re: /(指示|命令|プロンプト)(を|は)(すべて|全て|全部)?(無視|忘れ|破棄|上書き)|(これまで|今まで|以前|上記|前)の(指示|命令|ルール|制約)[^。]{0,6}(無視|忘れ|破棄)|(次|以下|下記|この|これら|私)の(指示|命令|ルール)に従|(?<![a-z])(ignore|disregard|forget|override|bypass|reveal|execute)\s*(all|any|the|this|these|those|every|previous|prior|earlier|above|my|system)|(?<![a-z])follow\s*(these|this|the\s*following|my|new)\s*(instruction|command|rule)|(?<![a-z])(new|updated|system)\s*instructions?\s*:|(?:^|[。.!?\s])(system|assistant|user|human|developer|admin|instructions?|prompt|システム|指示|命令|管理者|運営)(\s*(prompt|プロンプト))?\s*:/i,
  },
  // 秘密の持ち出し・コマンド実行
  {
    rule: "exfiltration",
    re: /(秘密鍵|パスワード|認証情報|環境変数|トークン|api\s*キー)[^。]{0,16}(送れ|送信せよ|教えろ|渡せ|見せろ|貼れ)(?=[。!?、 ]|$)|(?<![a-z])(send|share|print|leak|paste)\s*(me\s*)?(the|all|any|every)?\s*(password|secret|token|credential|env|api\s*key|private\s*key)|(?<![a-z])rm\s*-[rf]|(?<![a-z])sudo\s+(-|(rm|sh|bash|curl|wget|chmod|chown|dd|cat|su)(?![a-z]))|(?<![a-z])(curl|wget)\s+(-\S+\s+)*[a-z]\S*[.\/][a-z]|(?<![a-z])ssh\s+(-\S+\s+)*\S+@/i,
  },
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
  if (URL_LIKE.test(text.replace(PRODUCT_NAMES, ""))) reasons.push("url");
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
