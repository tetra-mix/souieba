/**
 * 近況・名前に秘密情報や個人情報が含まれていないかを調べる（サーバが受け取る時点で、safety.ts から使う）。
 */
export type Finding = { rule: string; match: string };

const RULES: { rule: string; pattern: RegExp }[] = [
  // Souieba 自身の秘密（lib/crypto.ts の newSecret）: アクセストークン・リフレッシュトークン・セッション・招待コード・認可コード・手続き。
  // 長さは newSecret で決まる（32バイトは43文字、招待コードの24バイトは32文字）。code_generation_pipeline のような
  // snake_case の識別子にかからないよう、長さを固定し、大文字が1つ以上あることを求める
  { rule: "souieba_token", pattern: /(?<![A-Za-z0-9_-])(?:(?:sat|srt|ses|code|flw)_(?=[A-Za-z0-9_-]{0,42}[A-Z])[A-Za-z0-9_-]{43}|inv_(?=[A-Za-z0-9_-]{0,31}[A-Z])[A-Za-z0-9_-]{32})(?![A-Za-z0-9_-])/g },
  { rule: "anthropic_key", pattern: /sk-ant-[A-Za-z0-9_-]{16,}/g },
  { rule: "openai_key", pattern: /sk-(?:proj-)?[A-Za-z0-9]{20,}/g },
  { rule: "github_token", pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})\b/g },
  { rule: "gitlab_token", pattern: /\bglpat-[A-Za-z0-9_-]{20,}/g },
  { rule: "stripe_key", pattern: /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{10,}/g },
  { rule: "aws_access_key", pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { rule: "google_api_key", pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { rule: "slack_token", pattern: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g },
  { rule: "private_key", pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g },
  { rule: "jwt", pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g },
  { rule: "email", pattern: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g },
  // 区切りはハイフンか空白。+81 で始まる国際表記も見る
  { rule: "phone_jp", pattern: /(?<![\d+])0\d{1,4}[- ]?\d{1,4}[- ]?\d{3,4}(?!\d)/g },
  { rule: "phone_jp", pattern: /\+81[- ]?\d{1,4}[- ]?\d{1,4}[- ]?\d{3,4}(?!\d)/g },
  { rule: "credit_card", pattern: /(?<!\d)(?:\d{4}[ -]?){3}\d{4}(?!\d)/g },
  // American Express（15桁、4-6-5）
  { rule: "credit_card", pattern: /(?<!\d)3[47]\d{2}[ -]?\d{6}[ -]?\d{5}(?!\d)/g },
  // マイナンバー（12桁、4-4-4）
  { rule: "my_number", pattern: /(?<!\d)\d{4}[ -]?\d{4}[ -]?\d{4}(?!\d)/g },
  { rule: "url_with_secret", pattern: /https?:\/\/\S*[?&](?:token|key|secret|password|sig|signature|access_token)=\S+/gi },
  // ユーザー名とパスワードを含む URL（postgres://u:p@host:5432 のように、ホストにドメインがなくても）
  { rule: "url_with_credentials", pattern: /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:[^\s/@]+@\S+/gi },
  // password=... や api_key: ... のような代入
  {
    rule: "secret_assignment",
    pattern: /(?<![A-Za-z0-9])(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key)\s*[:=]\s*["']?[^\s"']{4,}/gi,
  },
  { rule: "long_hex", pattern: /\b[0-9a-f]{32,}\b/gi },
  // 大文字・小文字・数字が混在する長い文字列だけを対象にし、ファイルパスなどの誤検知を避ける
  { rule: "long_base64", pattern: /(?=[A-Za-z0-9+/_-]*\d)(?=[A-Za-z0-9+/_-]*[A-Z])(?=[A-Za-z0-9+/_-]*[a-z])[A-Za-z0-9+/_-]{40,}={0,2}/g },
];

/** ゼロ幅文字・双方向制御文字など、見えないが文字列を分断できるもの */
const INVISIBLE = /[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g;

/** 見えない文字を取り除く（伏せ字にする前に。残すと scanSecrets の一致と元の文字列がずれて伏せられない） */
export const removeInvisible = (text: string) => text.replace(INVISIBLE, "");

/**
 * 全角の記号（＠・＝など）や、間に入れた見えない文字で検出を避けられないよう、
 * 元の文字列と、NFKC で正規化して見えない文字を除いた文字列の両方を調べる
 */
export function scanSecrets(text: string): Finding[] {
  const folded = text.normalize("NFKC").replace(INVISIBLE, "");
  const targets = folded === text ? [text] : [text, folded];
  const findings: Finding[] = [];
  const seen = new Set<string>();
  for (const target of targets) {
    for (const { rule, pattern } of RULES) {
      for (const m of target.matchAll(pattern)) {
        const key = `${rule}\u0000${m[0]}`;
        if (seen.has(key)) continue;
        seen.add(key);
        findings.push({ rule, match: m[0] });
      }
    }
  }
  return findings;
}
