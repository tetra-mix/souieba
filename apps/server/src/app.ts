/**
 * Hono のアプリ（Durable Object の中で動く）。
 *  - /mcp: Remote MCP（OAuth のアクセストークン）
 *  - /oauth/*・/.well-known/*: OAuth 2.1 の認可サーバとメタデータ
 *  - /api/*: Web 画面（React。Workers Static Assets から配信）が呼ぶ同一オリジンの API（ログインセッションの Cookie）
 * 画面そのものは Static Assets が返し、認証・認可・保存はすべてここで行う。
 */
import { type Context, Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";
import { z } from "zod";
import { type Mailer, createMailer } from "./auth/mail.ts";
import {
  ALL_SCOPES,
  OAuthError,
  SCOPES,
  authenticateBearer,
  authorizationServerMetadata,
  checkAuthorize,
  decideAuthorize,
  protectedResourceMetadata,
  registerClient,
  revokeToken,
  tokenRequest,
  wwwAuthenticate,
} from "./auth/oauth.ts";
import {
  RECENT_LOGIN_MS,
  SESSION_TTL_MS,
  authenticationOptions,
  createSession,
  deletePasskey,
  deleteSession,
  passkeysOf,
  readSession,
  registrationOptions,
  requireRecentLogin,
  startEmail,
  verifyAuthentication,
  verifyEmail,
  verifyRegistration,
} from "./auth/web-auth.ts";
import { bodyLimit } from "./body-limit.ts";
import type { Config } from "./config.ts";
import type { DB } from "./db/index.ts";
import { ApiError, badRequest, forbidden, tooManyRequests, unauthorized } from "./errors.ts";
import { SecretBox, newId } from "./lib/crypto.ts";
import { type McpDeps, callTool, handleMcpMessage } from "./mcp/server.ts";
import { isLoopback, isPrivateOrLoopback, normalizeIp, rateLimitKey } from "./net.ts";
import { RateLimiter } from "./ratelimit.ts";
import { activeAccount, deleteAccount, exportAccount, listAgentConnections, personOfAccount, renamePerson, revokeAgentConnection } from "./services/account.ts";
import type { Ctx, Principal } from "./services/context.ts";
import type { Fetcher } from "./services/events.ts";
import { acceptInvite, previewInvite } from "./services/invites.ts";

export const VERSION = "3.0.0";

export type Env = { Variables: { clientIp: string; requestId: string } };

export type AppDeps = {
  db: DB;
  config: Config;
  now?: () => Date;
  /** 直前の接続元の IP（Workers では CF-Connecting-IP） */
  remoteAddr: (c: Context<Env>) => string;
  log?: (line: Record<string, unknown>) => void;
  /** 外への HTTP（Webhook・Client ID Metadata Document・メール）。テストで差し替える */
  fetcher?: Fetcher;
  mailer?: Mailer;
  /** MCP Apps の設定画面（1ファイルの HTML）。Workers では Static Assets から読む */
  loadSettingsHtml: () => Promise<string>;
  /** Webhook の送信待ちができたときに起こす（Durable Object の alarm） */
  wakeOutbox?: (at: Date) => void;
  /** X-Forwarded-For を信頼するか（Workers では使わない） */
  trustProxy?: "loopback" | "private" | "none";
};

const API_BODY_LIMIT = 32 * 1024;
const MCP_BODY_LIMIT = 64 * 1024;

/** 認証なしで呼べる経路（Worker の入口の検査で使う） */
export const PUBLIC_PATHS = [
  "/healthz",
  "/.well-known/oauth-protected-resource",
  "/.well-known/oauth-protected-resource/mcp",
  "/.well-known/oauth-authorization-server",
  "/oauth/register",
  "/oauth/token",
  "/oauth/revoke",
];

export function createApp(deps: AppDeps) {
  const { db, config } = deps;
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? ((line) => console.log(JSON.stringify(line)));
  const fetcher: Fetcher = deps.fetcher ?? ((req) => fetch(req));
  const mailer = deps.mailer ?? createMailer(config, log);
  const box = new SecretBox(config.secretKey);
  const mcpDeps: McpDeps = { version: VERSION, box, fetcher, loadSettingsHtml: deps.loadSettingsHtml };
  const fetchFn = ((input: RequestInfo | URL, init?: RequestInit) => fetcher(new Request(input, init))) as typeof fetch;

  // Durable Object の中の制限（メモリ上）。入口（worker.ts）でも IP ごとに数える
  const limits = {
    auth: new RateLimiter(20, 60_000),
    mcp: new RateLimiter(120, 60_000),
    api: new RateLimiter(120, 60_000),
  };

  const sessionCookie = config.insecureDev ? "souieba_session" : "__Host-souieba_session";
  const flowCookie = config.insecureDev ? "souieba_flow" : "__Host-souieba_flow";
  const cookieBase = { path: "/", httpOnly: true, secure: !config.insecureDev, sameSite: "Lax" as const };

  const ctxOf = (c: Context<Env>): Ctx => ({
    db,
    config,
    now: now(),
    requestId: c.get("requestId"),
    wakeOutbox: deps.wakeOutbox ?? (() => {}),
  });

  const app = new Hono<Env>();

  app.onError((err, c) => {
    if (err instanceof ApiError) {
      return c.json({ ok: false, error: { code: err.code, message: err.message, retryable: err.retryable, requestId: c.get("requestId"), ...(err.details ? { details: err.details } : {}) } }, err.status);
    }
    if (err instanceof OAuthError) return c.json({ error: err.error, error_description: err.description }, err.status);
    log({ level: "error", msg: "unhandled", requestId: c.get("requestId"), error: err instanceof Error ? err.message : String(err) });
    return c.json({ ok: false, error: { code: "internal", message: "内部エラー", retryable: true, requestId: c.get("requestId") } }, 500);
  });
  app.notFound((c) => c.json({ ok: false, error: { code: "not_found", message: "Not Found" } }, 404));

  // 送信元・requestId・アクセスログ（本文・トークン・Cookie は記録しない）
  app.use("*", async (c, next) => {
    const started = Date.now();
    const peer = normalizeIp(deps.remoteAddr(c));
    const tp = deps.trustProxy ?? "none";
    const trusts = tp === "loopback" ? isLoopback(peer) : tp === "private" ? isPrivateOrLoopback(peer) : false;
    const forwarded = c.req.header("x-forwarded-for")?.split(",").at(-1)?.trim();
    c.set("clientIp", trusts && forwarded ? normalizeIp(forwarded) : peer);
    c.set("requestId", newId("req"));
    await next();
    c.header("X-Request-Id", c.get("requestId"));
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Cache-Control", "no-store");
    c.header("Referrer-Policy", "no-referrer");
    if (config.logLevel !== "error") {
      log({ level: "info", method: c.req.method, route: c.req.routePath, status: c.res.status, ms: Date.now() - started, ip: c.get("clientIp"), requestId: c.get("requestId") });
    }
  });

  const limit = (which: keyof typeof limits) => async (c: Context<Env>, next: () => Promise<void>) => {
    if (!limits[which].take(rateLimitKey(c.get("clientIp")), Date.now())) throw tooManyRequests();
    await next();
  };

  app.get("/healthz", (c) => c.json({ ok: true, version: VERSION }));

  // ---- OAuth メタデータ ----
  const prm = (c: Context<Env>) => c.json(protectedResourceMetadata(ctxOf(c)));
  app.get("/.well-known/oauth-protected-resource", prm);
  app.get("/.well-known/oauth-protected-resource/mcp", prm);
  app.get("/.well-known/oauth-authorization-server", (c) => c.json(authorizationServerMetadata(ctxOf(c))));

  // ---- OAuth エンドポイント（MCP ホストが呼ぶ。Cookie は使わない） ----
  app.use("/oauth/*", bodyLimit(API_BODY_LIMIT), limit("auth"));
  const oauthJson = (c: Context<Env>, body: unknown, status: 200 | 201 = 200) => {
    c.header("Pragma", "no-cache");
    return c.json(body as object, status);
  };
  app.post("/oauth/register", async (c) => {
    const body = await c.req.json().catch(() => null);
    return oauthJson(c, registerClient(ctxOf(c), body), 201);
  });
  app.post("/oauth/token", async (c) => {
    const form = await formBody(c);
    return oauthJson(c, await tokenRequest(ctxOf(c), form, fetchFn));
  });
  app.post("/oauth/revoke", async (c) => {
    await revokeToken(ctxOf(c), await formBody(c));
    return c.body(null, 200);
  });

  // ---- Remote MCP ----
  app.use("/mcp", bodyLimit(MCP_BODY_LIMIT));
  app.on(["GET", "DELETE", "PUT", "PATCH"], "/mcp", (c) => {
    c.header("Allow", "POST");
    return c.json({ ok: false, error: { code: "method_not_allowed", message: "POST だけに対応しています" } }, 405);
  });
  app.post("/mcp", async (c) => {
    const ctx = ctxOf(c);
    const principal = await authenticateBearer(ctx, c.req.header("authorization"));
    if (!principal) {
      c.header("WWW-Authenticate", wwwAuthenticate(ctx));
      return c.json({ ok: false, error: { code: "unauthorized", message: "認証が必要です" } }, 401);
    }
    if (!limits.mcp.take(principal.connectionId!, Date.now())) throw tooManyRequests();
    let msg: unknown;
    try {
      msg = await c.req.json();
    } catch {
      return c.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
    }
    if (Array.isArray(msg) || !msg || typeof msg !== "object" || (msg as { jsonrpc?: unknown }).jsonrpc !== "2.0" || typeof (msg as { method?: unknown }).method !== "string") {
      // レスポンス（サーバからの要求への返事）は受け付けるだけ
      if (msg && typeof msg === "object" && !Array.isArray(msg) && ("result" in msg || "error" in msg)) return c.body(null, 202);
      return c.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } }, 400);
    }
    try {
      const out = await handleMcpMessage(ctx, mcpDeps, principal, msg as never, {
        session: c.req.header("mcp-session-id"),
        protocolVersion: c.req.header("mcp-protocol-version"),
      });
      if (!out) return c.body(null, 202);
      if (out.sessionId) c.header("Mcp-Session-Id", out.sessionId);
      return c.json(out.body as object);
    } catch (e) {
      if (e instanceof ApiError && e.code === "insufficient_scope") {
        c.header("WWW-Authenticate", wwwAuthenticate(ctx, { error: "insufficient_scope", scope: String(e.details?.scope ?? "") }));
        return c.json({ ok: false, error: { code: e.code, message: e.message } }, 403);
      }
      throw e;
    }
  });

  // ---- Web 画面の API ----
  app.use("/api/*", bodyLimit(API_BODY_LIMIT), limit("api"), async (c, next) => {
    // CSRF: 状態を変える要求は、同じオリジンの画面からの JSON だけ
    if (c.req.method !== "GET" && c.req.method !== "HEAD") {
      const origin = c.req.header("origin");
      if (origin !== config.publicUrl) throw forbidden("この操作は Souieba の画面からだけ行えます");
      const site = c.req.header("sec-fetch-site");
      if (site && site !== "same-origin") throw forbidden("この操作は Souieba の画面からだけ行えます");
      if (c.req.method !== "DELETE" && !c.req.header("content-type")?.startsWith("application/json")) {
        throw badRequest("invalid_content_type", "JSON で送ってください");
      }
    }
    await next();
  });

  const json = async <T extends z.ZodType>(c: Context<Env>, schema: T): Promise<z.infer<T>> => {
    const raw = await c.req.json().catch(() => {
      throw badRequest("invalid_json", "JSON が不正です");
    });
    const r = schema.safeParse(raw);
    if (!r.success) throw badRequest("invalid_arguments", "入力が不正です", { issues: r.error.issues.map((i) => i.path.join(".")) });
    return r.data;
  };

  const session = async (c: Context<Env>) => {
    const s = await readSession(ctxOf(c), getCookie(c, sessionCookie));
    if (!s) throw unauthorized("ログインしてください");
    return s;
  };
  const startSession = async (c: Context<Env>, accountId: string) => {
    const old = getCookie(c, sessionCookie);
    if (old) await deleteSession(ctxOf(c), old);
    setCookie(c, sessionCookie, await createSession(ctxOf(c), accountId), { ...cookieBase, maxAge: SESSION_TTL_MS / 1000 });
    deleteCookie(c, flowCookie, { path: "/", secure: !config.insecureDev });
  };
  const setFlow = (c: Context<Env>, token: string) => setCookie(c, flowCookie, token, { ...cookieBase, sameSite: "Strict", maxAge: 15 * 60 });

  app.get("/api/config", (c) => c.json({ ok: true, data: { registration: config.registration, mcpUrl: config.mcpUrl, version: VERSION } }));

  app.use("/api/email/*", limit("auth"));
  app.use("/api/passkey/*", limit("auth"));
  app.use("/api/invites/*", limit("auth"));

  app.post("/api/email/start", async (c) => {
    const b = await json(c, z.strictObject({ email: z.string().max(320), purpose: z.enum(["signup", "recover"]), inviteCode: z.string().max(100).optional() }));
    return c.json({ ok: true, data: await startEmail(ctxOf(c), mailer, b) });
  });
  app.post("/api/email/verify", async (c) => {
    const b = await json(c, z.strictObject({ challengeId: z.string().max(60), code: z.string().max(20), inviteCode: z.string().max(100).optional() }));
    const r = await verifyEmail(ctxOf(c), b);
    setFlow(c, r.flowToken);
    return c.json({ ok: true, data: { purpose: r.purpose } });
  });
  app.post("/api/passkey/register/options", async (c) => {
    await json(c, z.strictObject({}));
    const s = await readSession(ctxOf(c), getCookie(c, sessionCookie));
    const flowToken = getCookie(c, flowCookie);
    // 登録・復旧の途中（flow あり）なら flow を、なければログイン中のアカウントに追加する（最近ログインしたときだけ）
    if (!flowToken && s) requireRecentLogin(ctxOf(c), s);
    const r = await registrationOptions(ctxOf(c), flowToken ? { flowToken } : s ? { sessionAccountId: s.accountId } : {});
    setFlow(c, r.flowToken);
    return c.json({ ok: true, data: { options: r.options, purpose: r.purpose } });
  });
  app.post("/api/passkey/register/verify", async (c) => {
    const b = await json(
      c,
      z.strictObject({ response: z.record(z.string(), z.unknown()), displayName: z.string().max(100).optional(), passkeyName: z.string().max(100).optional() }),
    );
    const s = await readSession(ctxOf(c), getCookie(c, sessionCookie));
    const r = await verifyRegistration(ctxOf(c), {
      flowToken: getCookie(c, flowCookie),
      response: b.response as unknown as RegistrationResponseJSON,
      displayName: b.displayName,
      passkeyName: b.passkeyName,
      sessionAccountId: s?.accountId,
    });
    await startSession(c, r.accountId);
    if (r.purpose === "recover") {
      // 本人が知らない復旧に気づけるよう、知らせる
      const email = activeAccount(ctxOf(c), r.accountId)?.email;
      if (email) {
        await mailer({
          to: email,
          subject: "Souieba: Passkey を作り直しました",
          text: `メールの確認コードで Souieba のアカウントを復旧し、新しい Passkey を作りました。これまでの Passkey とログイン、AI ホストに渡したアクセスはすべて無効になりました。AI ホストからは、もう一度 Souieba に接続し直してください。\n\n心当たりがなければ、すぐに ${config.publicUrl}/recover から復旧し直し、アカウントの画面で AI ホストの接続を確かめてください。`,
        }).catch(() => undefined);
      }
    }
    return c.json({ ok: true, data: { purpose: r.purpose } });
  });
  app.post("/api/passkey/login/options", async (c) => {
    await json(c, z.strictObject({}));
    const r = await authenticationOptions(ctxOf(c));
    setFlow(c, r.flowToken);
    return c.json({ ok: true, data: { options: r.options } });
  });
  app.post("/api/passkey/login/verify", async (c) => {
    const b = await json(c, z.strictObject({ response: z.record(z.string(), z.unknown()) }));
    const r = await verifyAuthentication(ctxOf(c), { flowToken: getCookie(c, flowCookie), response: b.response as unknown as AuthenticationResponseJSON });
    await startSession(c, r.accountId);
    return c.json({ ok: true, data: {} });
  });
  app.post("/api/logout", async (c) => {
    await deleteSession(ctxOf(c), getCookie(c, sessionCookie));
    deleteCookie(c, sessionCookie, { path: "/", secure: !config.insecureDev });
    return c.json({ ok: true, data: {} });
  });

  app.get("/api/me", async (c) => {
    const s = await session(c);
    const ctx = ctxOf(c);
    const person = personOfAccount(ctx, s.accountId)!;
    const account = activeAccount(ctx, s.accountId)!;
    return c.json({
      ok: true,
      data: {
        personId: person.id,
        displayName: person.displayName,
        email: account.email,
        passkeys: passkeysOf(ctx, s.accountId).map((p) => ({ id: p.id, name: p.name, createdAt: p.createdAt, lastUsedAt: p.lastUsedAt, backedUp: p.backedUp })),
        agentConnections: listAgentConnections(ctx, s.accountId),
        recentLogin: s.createdAt > new Date(ctx.now.getTime() - RECENT_LOGIN_MS).toISOString(),
        mcpUrl: config.mcpUrl,
      },
    });
  });
  app.patch("/api/me", async (c) => {
    const s = await session(c);
    const b = await json(c, z.strictObject({ displayName: z.string().max(100) }));
    return c.json({ ok: true, data: renamePerson(ctxOf(c), s.personId, b.displayName) });
  });
  app.delete("/api/me/passkeys/:id", async (c) => {
    const s = await session(c);
    requireRecentLogin(ctxOf(c), s);
    deletePasskey(ctxOf(c), s.accountId, s.personId, c.req.param("id"));
    return c.json({ ok: true, data: {} });
  });
  app.delete("/api/me/agent-connections/:id", async (c) => {
    const s = await session(c);
    revokeAgentConnection(ctxOf(c), s.accountId, s.personId, c.req.param("id"));
    return c.json({ ok: true, data: {} });
  });
  app.get("/api/me/export", async (c) => {
    const s = await session(c);
    c.header("Content-Disposition", 'attachment; filename="souieba-export.json"');
    return c.json(exportAccount(ctxOf(c), s.accountId, s.personId));
  });
  app.post("/api/me/delete", async (c) => {
    const s = await session(c);
    await json(c, z.strictObject({ confirm: z.literal("DELETE") }));
    // 取り消せない操作なので、直前に Passkey でログインし直したときだけ
    requireRecentLogin(ctxOf(c), s);
    deleteAccount(ctxOf(c), s.accountId, s.personId);
    deleteCookie(c, sessionCookie, { path: "/", secure: !config.insecureDev });
    return c.json({ ok: true, data: {} });
  });

  app.post("/api/invites/preview", async (c) => {
    const b = await json(c, z.strictObject({ code: z.string().max(100) }));
    // ログインしていれば、その人が登録に使った招待も見られる（登録で1回分を使っている）
    const s = await readSession(ctxOf(c), getCookie(c, sessionCookie));
    return c.json({ ok: true, data: await previewInvite(ctxOf(c), b.code, s?.personId) });
  });
  app.post("/api/invites/accept", async (c) => {
    const s = await session(c);
    const b = await json(c, z.strictObject({ code: z.string().max(100) }));
    return c.json({ ok: true, data: await acceptInvite(ctxOf(c), s.personId, b.code) });
  });

  const AuthorizeParamsSchema = z.object({
    response_type: z.string().max(50).optional(),
    client_id: z.string().max(2000).optional(),
    redirect_uri: z.string().max(2000).optional(),
    scope: z.string().max(1000).optional(),
    state: z.string().max(2000).optional(),
    code_challenge: z.string().max(200).optional(),
    code_challenge_method: z.string().max(20).optional(),
    resource: z.string().max(2000).optional(),
  });
  app.post("/api/oauth/check", async (c) => {
    const b = await json(c, z.strictObject({ params: AuthorizeParamsSchema }));
    try {
      const r = await checkAuthorize(ctxOf(c), b.params, fetchFn);
      if (!r.ok) return c.json({ ok: true, data: { redirect: r.redirect } });
      return c.json({
        ok: true,
        data: { client: r.client, redirectHost: new URL(r.redirectUri).host, scopes: r.scopes.map((s) => ({ scope: s, ...SCOPES[s] })) },
      });
    } catch (e) {
      if (e instanceof OAuthError) throw badRequest(e.error, e.description);
      throw e;
    }
  });
  app.post("/api/oauth/decide", async (c) => {
    const s = await session(c);
    const b = await json(c, z.strictObject({ params: AuthorizeParamsSchema, approve: z.boolean(), scopes: z.array(z.enum(ALL_SCOPES as [string, ...string[]])).max(20) }));
    try {
      return c.json({ ok: true, data: { redirect: await decideAuthorize(ctxOf(c), s.accountId, b.params, b.approve, b.scopes, fetchFn) } });
    } catch (e) {
      if (e instanceof OAuthError) throw badRequest(e.error, e.description);
      throw e;
    }
  });

  // Web の設定画面（MCP Apps と同じ画面）が呼ぶツール。設定画面専用のツールも、Passkey でログインした本人の操作として呼べる
  app.post("/api/app/call", async (c) => {
    const s = await session(c);
    const b = await json(c, z.strictObject({ name: z.string().max(100), arguments: z.record(z.string(), z.unknown()).optional() }));
    const principal: Principal = { accountId: s.accountId, personId: s.personId, connectionId: null, scopes: new Set(ALL_SCOPES), via: "web" };
    const { out } = await callTool(ctxOf(c), principal, b.name, b.arguments ?? {}, "web");
    return c.json({ ok: true, data: out.data, requestId: c.get("requestId") });
  });

  return app;
}

async function formBody(c: Context<Env>): Promise<Record<string, string>> {
  const type = c.req.header("content-type") ?? "";
  if (!type.startsWith("application/x-www-form-urlencoded")) throw new OAuthError("invalid_request", "application/x-www-form-urlencoded で送ってください");
  const params = new URLSearchParams(await c.req.text());
  const out: Record<string, string> = {};
  for (const [k, v] of params) {
    if (k in out) throw new OAuthError("invalid_request", `${k} が重複しています`);
    out[k] = v;
  }
  return out;
}
