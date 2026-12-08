import { z } from "zod";
import { fromB64 } from "./lib/crypto.ts";
import { isLoopback } from "./net.ts";

const EnvSchema = z.object({
  SOUIEBA_PUBLIC_URL: z.url(),
  SOUIEBA_LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
  /** 保存時の暗号化（Webhook の署名用の秘密）と MCP セッション ID の署名に使う鍵。32 バイトの base64。wrangler secret で入れる */
  SOUIEBA_SECRET_KEY: z.string().min(1),
  /** 新規登録。open は誰でも、invite は招待リンクからだけ、closed は止める */
  SOUIEBA_REGISTRATION: z.enum(["open", "invite", "closed"]).default("invite"),
  /** 招待なしで登録できるメールアドレス（カンマ区切り）。招待制で最初の利用者（運営者）が登録するため */
  SOUIEBA_SIGNUP_ALLOWLIST: z.string().default(""),
  SOUIEBA_MAX_ACCOUNTS: z.coerce.number().int().min(1).default(1000),
  /** メールの送り方。resend は Resend の API、log は送らずにログへ出す（手元の開発用。公開 URL が localhost のときだけ） */
  SOUIEBA_MAIL: z.enum(["resend", "log"]).default("resend"),
  SOUIEBA_MAIL_FROM: z.string().default("Souieba <no-reply@souieba.invalid>"),
  RESEND_API_KEY: z.string().optional(),
});

export type Config = {
  publicUrl: string;
  /** WebAuthn の RP ID（公開 URL のホスト名） */
  rpId: string;
  /** Remote MCP のエンドポイント（OAuth の resource / audience） */
  mcpUrl: string;
  logLevel: "debug" | "info" | "warn" | "error";
  secretKey: Uint8Array;
  registration: "open" | "invite" | "closed";
  /** 招待なしで登録できるメールアドレス（小文字） */
  signupAllowlist: string[];
  maxAccounts: number;
  mail: { kind: "resend"; from: string; apiKey: string } | { kind: "log" };
  /** http://localhost で動かしている（Cookie の Secure・__Host- を外す） */
  insecureDev: boolean;
};

export class ConfigError extends Error {}

/** 環境変数を検証する。公開するときは https にする。http は手元で動かす開発用（localhost）のときだけ許す */
export function loadConfig(env: Record<string, string | undefined>): Config {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("\n  ");
    throw new ConfigError(`設定が不正です:\n  ${msg}`);
  }
  const e = parsed.data;
  const url = new URL(e.SOUIEBA_PUBLIC_URL);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const local = host === "localhost" || isLoopback(host);
  if (url.protocol !== "https:" && !local) {
    throw new ConfigError("SOUIEBA_PUBLIC_URL は https にしてください（http は手元で動かす開発用の localhost だけ）。");
  }
  let secretKey: Uint8Array;
  try {
    secretKey = fromB64(e.SOUIEBA_SECRET_KEY);
  } catch {
    throw new ConfigError("SOUIEBA_SECRET_KEY は base64 にしてください（openssl rand -base64 32）。");
  }
  if (secretKey.length !== 32) throw new ConfigError("SOUIEBA_SECRET_KEY は 32 バイトにしてください（openssl rand -base64 32）。");

  let mail: Config["mail"];
  if (e.SOUIEBA_MAIL === "log") {
    if (!local) throw new ConfigError("SOUIEBA_MAIL=log は手元の開発用です。公開するときは resend にしてください。");
    mail = { kind: "log" };
  } else {
    if (!e.RESEND_API_KEY) throw new ConfigError("RESEND_API_KEY がありません（wrangler secret put RESEND_API_KEY）。");
    mail = { kind: "resend", from: e.SOUIEBA_MAIL_FROM, apiKey: e.RESEND_API_KEY };
  }

  return {
    publicUrl: url.origin,
    rpId: url.hostname,
    mcpUrl: `${url.origin}/mcp`,
    logLevel: e.SOUIEBA_LOG_LEVEL,
    secretKey,
    registration: e.SOUIEBA_REGISTRATION,
    signupAllowlist: e.SOUIEBA_SIGNUP_ALLOWLIST.split(",")
      .map((x) => x.trim().toLowerCase())
      .filter(Boolean),
    maxAccounts: e.SOUIEBA_MAX_ACCOUNTS,
    mail,
    insecureDev: url.protocol === "http:",
  };
}
