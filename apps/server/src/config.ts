import { z } from "zod";
import { fromB64 } from "./lib/crypto.ts";
import { isLoopback } from "./net.ts";

const EnvSchema = z.object({
  SOUIEBA_PUBLIC_URL: z.url(),
  SOUIEBA_LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
  /** 保存時の暗号化（Webhook の署名用の秘密）と MCP セッション ID の署名に使う鍵。32 バイトの base64。wrangler secret で入れる */
  SOUIEBA_SECRET_KEY: z.string().min(1),
  /** 新規登録。open は誰でも、invite は招待リンクからだけ（最初の1人を除く）、closed は止める */
  SOUIEBA_REGISTRATION: z.enum(["open", "invite", "closed"]).default("open"),
  SOUIEBA_MAX_ACCOUNTS: z.coerce.number().int().min(1).default(1000),
  /** 管理画面（/admin）を使えるアカウントの ID（カンマ区切り）。空なら誰も使えない */
  SOUIEBA_ADMIN_ACCOUNT_IDS: z.string().default(""),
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
  maxAccounts: number;
  /** 管理画面を使えるアカウントの ID */
  adminAccountIds: ReadonlySet<string>;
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

  return {
    publicUrl: url.origin,
    rpId: url.hostname,
    mcpUrl: `${url.origin}/mcp`,
    logLevel: e.SOUIEBA_LOG_LEVEL,
    secretKey,
    registration: e.SOUIEBA_REGISTRATION,
    maxAccounts: e.SOUIEBA_MAX_ACCOUNTS,
    adminAccountIds: new Set(
      e.SOUIEBA_ADMIN_ACCOUNT_IDS.split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    ),
    insecureDev: url.protocol === "http:",
  };
}
