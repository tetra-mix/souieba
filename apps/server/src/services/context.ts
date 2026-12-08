import type { Config } from "../config.ts";
import type { DB } from "../db/index.ts";
import { badRequest } from "../errors.ts";

/** サービス層に渡す、リクエストごとの文脈 */
export type Ctx = {
  db: DB;
  config: Config;
  now: Date;
  requestId: string;
  /** Webhook の送信待ちが増えたときに、送信の処理を起こす（Durable Object の alarm） */
  wakeOutbox: (at: Date) => void;
};

/** 操作する本人。MCP ではアクセストークン、Web ではログインセッションから決まる */
export type Principal = {
  accountId: string;
  personId: string;
  /** AI ホストとの接続。Web のセッションでは null */
  connectionId: string | null;
  scopes: ReadonlySet<string>;
  via: "mcp" | "web";
};

/** AI ホスト（OAuth の接続）からの呼び出しだけが持つ接続 ID。Web からの呼び出しは断る */
export function requireConnectionId(p: Principal): string {
  if (!p.connectionId) throw badRequest("mcp_only", "この操作は AI ホストからだけ行えます");
  return p.connectionId;
}
