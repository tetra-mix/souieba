/**
 * Cloudflare Workers の入口。
 *  - Web 画面（React。apps/web を Vite でビルドしたもの）は Static Assets が返す（wrangler.toml の [assets]）
 *  - /mcp・/api/*・/oauth/*・/.well-known/* は、入口の検査とレート制限のあと、Durable Object（SQLite）の中の app.ts で捌く
 *  - Webhook の送信は Durable Object の alarm、保持期間の処理は cron
 * 設計: docs/design/server.md
 */
import { DurableObject } from "cloudflare:workers";
import { createApp } from "./app.ts";
import { type Config, loadConfig } from "./config.ts";
import { type DB, createDb, migrate } from "./db/index.ts";
import { clientIp, edgeGuard, isAuthPath, isDynamicPath } from "./edge.ts";
import { SecretBox, newId } from "./lib/crypto.ts";
import { rateLimitKey } from "./net.ts";
import type { UiPage } from "./mcp/server.ts";
import { runRetention } from "./retention.ts";
import { processOutbox } from "./services/events.ts";

type RateLimit = { limit(options: { key: string }): Promise<{ success: boolean }> };

export type WorkerEnv = {
  INSTANCE: DurableObjectNamespace<SouiebaInstance>;
  ASSETS: Fetcher;
  RATE_LIMITER?: RateLimit;
  AUTH_RATE_LIMITER?: RateLimit;
};

/**
 * v3 のデータを置く Durable Object の名前。v2 の Relay は "default" に置いていた（v3 からは読まない）。
 * 将来インスタンスを分けるときは、ここで名前を引き分ける
 */
const INSTANCE_NAME = "v3";

// 拡張子なしで取る。Static Assets の既定（html_handling = auto-trailing-slash）は .html 付きを 307 で
// 拡張子なしへ転送し、ASSETS.fetch はその転送を追わないため、.html 付きだと画面を読めない
const UI_HTML_PATH: Record<UiPage, string> = { settings: "/mcp-app/settings", onboarding: "/mcp-app/onboarding" };

function workerConfig(env: WorkerEnv): Config {
  const vars: Record<string, string> = {};
  // [vars] と secret（SOUIEBA_*）は文字列で届く
  for (const [k, v] of Object.entries(env as Record<string, unknown>)) if (typeof v === "string") vars[k] = v;
  return loadConfig(vars);
}

export class SouiebaInstance extends DurableObject<WorkerEnv> {
  private readonly db: DB;
  private readonly config: Config;
  private readonly app: ReturnType<typeof createApp>;
  private readonly uiHtml = new Map<UiPage, Promise<string>>();

  constructor(ctx: DurableObjectState, env: WorkerEnv) {
    super(ctx, env);
    this.db = createDb(ctx.storage);
    this.config = workerConfig(env);
    // マイグレーションが終わるまで、リクエストを受け付けない
    ctx.blockConcurrencyWhile(async () => migrate(this.db));
    this.app = createApp({
      db: this.db,
      config: this.config,
      remoteAddr: (c) => clientIp(c.req.raw),
      loadUiHtml: (page) => this.loadUiHtml(page),
      wakeOutbox: (at) => this.wake(at),
    });
  }

  private loadUiHtml(page: UiPage): Promise<string> {
    const cached = this.uiHtml.get(page);
    if (cached) return cached;
    const html = this.env.ASSETS.fetch(new Request(`${this.config.publicUrl}${UI_HTML_PATH[page]}`)).then(async (res) => {
      if (!res.ok) {
        this.uiHtml.delete(page);
        throw new Error(`画面（${page}）の HTML を読めません（${res.status}）。apps/web をビルドしてからデプロイしてください`);
      }
      return res.text();
    });
    this.uiHtml.set(page, html);
    return html;
  }

  private wake(at: Date) {
    // 今の alarm より早いときだけ入れ直す
    void this.ctx.storage.getAlarm().then((cur) => {
      if (cur === null || cur > at.getTime()) return this.ctx.storage.setAlarm(at.getTime());
    });
  }

  override fetch(req: Request): Response | Promise<Response> {
    return this.app.fetch(req);
  }

  override async alarm() {
    const ctx = { db: this.db, config: this.config, now: new Date(), requestId: newId("alm"), wakeOutbox: (at: Date) => this.wake(at) };
    const next = await processOutbox(ctx, (r) => fetch(r), new SecretBox(this.config.secretKey));
    if (next) await this.ctx.storage.setAlarm(Math.max(next.getTime(), Date.now() + 1000));
  }

  retention() {
    return runRetention(this.db, new Date());
  }
}

const instance = (env: WorkerEnv) => env.INSTANCE.get(env.INSTANCE.idFromName(INSTANCE_NAME));

const tooMany = () =>
  Response.json({ ok: false, error: { code: "rate_limited", message: "リクエストが多すぎます", retryable: true } }, { status: 429, headers: { "retry-after": "60" } });

let warnedNoLimiter = false;

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (!isDynamicPath(url.pathname)) return env.ASSETS.fetch(req);
    const publicUrl = (env as unknown as Record<string, string>).SOUIEBA_PUBLIC_URL ?? url.origin;
    const blocked = edgeGuard(req, publicUrl);
    if (blocked) return blocked;
    if (!env.RATE_LIMITER || !env.AUTH_RATE_LIMITER) {
      if (!warnedNoLimiter) console.warn(JSON.stringify({ level: "warn", msg: "wrangler.toml の [[ratelimits]] がないため、入口のレート制限をしていません" }));
      warnedNoLimiter = true;
    }
    const key = rateLimitKey(clientIp(req));
    if (env.RATE_LIMITER && !(await env.RATE_LIMITER.limit({ key })).success) return tooMany();
    if (env.AUTH_RATE_LIMITER && isAuthPath(req) && !(await env.AUTH_RATE_LIMITER.limit({ key })).success) return tooMany();
    return instance(env).fetch(req);
  },

  async scheduled(_controller, env) {
    const r = await instance(env).retention();
    console.log(JSON.stringify({ level: "info", msg: "retention", ...r }));
  },
} satisfies ExportedHandler<WorkerEnv>;
