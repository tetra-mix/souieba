import type { Config } from "../config.ts";
import type { DB } from "../db/index.ts";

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
