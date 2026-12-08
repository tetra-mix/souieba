/**
 * テストの土台。node:sqlite の DB の上で、本番と同じ app.ts を動かす。
 * ブラウザ（Cookie・Origin）、Passkey、メール、MCP ホスト（OAuth・Remote MCP）を手元で再現する。
 */
import { createHash, randomBytes } from "node:crypto";
import { type AppDeps, createApp } from "../../src/app.ts";
import { type Config, loadConfig } from "../../src/config.ts";
import { MAX_BOUND_PARAMS, migrate } from "../../src/db/index.ts";
import type { Ctx } from "../../src/services/context.ts";
import { processOutbox } from "../../src/services/events.ts";
import { SecretBox } from "../../src/lib/crypto.ts";
import { SoftAuthenticator } from "./authenticator.ts";
import { openDb } from "./node-sqlite.ts";

export const PUBLIC_URL = "https://souieba.test";
export const T0 = new Date("2026-12-08T03:00:00Z");
export const SECRET_KEY = Buffer.alloc(32, 7).toString("base64");

export function testConfig(overrides: Partial<Config> = {}): Config {
  return {
    ...loadConfig({ SOUIEBA_PUBLIC_URL: PUBLIC_URL, SOUIEBA_SECRET_KEY: SECRET_KEY, RESEND_API_KEY: "test", SOUIEBA_REGISTRATION: "open" }),
    logLevel: "error",
    ...overrides,
  };
}

export type Sent = { to: string; subject: string; text: string };

export function harness(opts: { config?: Partial<Config>; fetcher?: AppDeps["fetcher"] } = {}) {
  const { db, storage } = openDb(":memory:");
  // Durable Object（workerd）は1つの文のバインド変数を100個までしか受け付けない。node:sqlite でも同じ制限で検査する
  const exec = storage.sql.exec;
  storage.sql.exec = (query, ...bindings) => {
    if (bindings.length > MAX_BOUND_PARAMS) throw new Error(`too many SQL variables (${bindings.length})`);
    return exec(query, ...bindings);
  };
  migrate(db);
  let now = new Date(T0);
  const clock = {
    get now() {
      return now;
    },
    advance(ms: number) {
      now = new Date(now.getTime() + ms);
    },
  };
  const mail: Sent[] = [];
  const webhooks: Request[] = [];
  let webhookHandler: (req: Request) => Promise<Response> = async () => new Response("ok");
  const fetcher =
    opts.fetcher ??
    (async (req: Request) => {
      webhooks.push(req.clone());
      return webhookHandler(req);
    });
  const config = testConfig(opts.config);
  let wakes = 0;
  const app = createApp({
    db,
    config,
    now: () => now,
    remoteAddr: () => "203.0.113.5",
    log: () => {},
    fetcher,
    mailer: async (m) => {
      mail.push(m);
    },
    loadSettingsHtml: async () => "<!doctype html><title>settings</title>",
    wakeOutbox: () => {
      wakes++;
    },
  });
  const ctx = (): Ctx => ({ db, config, now, requestId: "req_test", wakeOutbox: () => {} });

  /** ブラウザ。Cookie を持ち、同じオリジンから API を呼ぶ */
  function browser() {
    const jar = new Map<string, string>();
    async function api<T = any>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
      const res = await app.request(`${PUBLIC_URL}${path}`, {
        method,
        headers: {
          origin: PUBLIC_URL,
          "sec-fetch-site": "same-origin",
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
          cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; "),
          ...headers,
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      for (const sc of res.headers.getSetCookie()) {
        const [pair, ...attrs] = sc.split(";");
        const [k, v] = pair!.split("=");
        if (attrs.some((a) => /max-age=0/i.test(a)) || v === "") jar.delete(k!.trim());
        else jar.set(k!.trim(), v!.trim());
      }
      const text = await res.text();
      return { status: res.status, body: (text ? JSON.parse(text) : null) as T, headers: res.headers };
    }
    return { api, jar };
  }

  function lastCode(to: string): string {
    const m = [...mail].reverse().find((x) => x.to === to);
    const code = /\n(\d{8})\n/.exec(m?.text ?? "")?.[1];
    if (!code) throw new Error(`no code for ${to}`);
    return code;
  }

  /** メール確認と Passkey で登録し、ログインしたブラウザを返す */
  async function signup(email: string, displayName: string, inviteCode?: string) {
    const b = browser();
    const start = await b.api("POST", "/api/email/start", { email, purpose: "signup", ...(inviteCode ? { inviteCode } : {}) });
    if (start.status !== 200) throw new Error(JSON.stringify(start.body));
    const v = await b.api("POST", "/api/email/verify", { challengeId: start.body.data.challengeId, code: lastCode(email), ...(inviteCode ? { inviteCode } : {}) });
    if (v.status !== 200) throw new Error(JSON.stringify(v.body));
    const auth = await new SoftAuthenticator("souieba.test", PUBLIC_URL).init();
    const o = await b.api("POST", "/api/passkey/register/options", {});
    const r = await b.api("POST", "/api/passkey/register/verify", { response: await auth.register(o.body.data.options), displayName });
    if (r.status !== 200) throw new Error(JSON.stringify(r.body));
    const me = await b.api("GET", "/api/me");
    return { ...b, auth, personId: me.body.data.personId as string, email };
  }

  /** MCP ホスト。DCR → 同意（ブラウザ）→ トークン → Remote MCP */
  async function connectHost(user: { api: ReturnType<typeof browser>["api"] }, opts2: { scopes?: string[]; ui?: boolean } = {}) {
    const reg = await app.request(`${PUBLIC_URL}/oauth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ redirect_uris: ["https://host.example.com/callback"], client_name: "Test Host", token_endpoint_auth_method: "none" }),
    });
    const client = (await reg.json()) as { client_id: string };
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const params = {
      response_type: "code",
      client_id: client.client_id,
      redirect_uri: "https://host.example.com/callback",
      scope: (opts2.scopes ?? []).join(" "),
      state: "xyz",
      code_challenge: challenge,
      code_challenge_method: "S256",
      resource: `${PUBLIC_URL}/mcp`,
    };
    const d = await user.api("POST", "/api/oauth/decide", { params, approve: true, scopes: opts2.scopes ?? ALL });
    if (d.status !== 200) throw new Error(JSON.stringify(d.body));
    const code = new URL(d.body.data.redirect).searchParams.get("code")!;
    const tok = await token({ grant_type: "authorization_code", code, redirect_uri: params.redirect_uri, client_id: client.client_id, code_verifier: verifier, resource: params.resource });
    let accessToken = tok.body.access_token as string;
    let refreshToken = tok.body.refresh_token as string;
    let sessionId: string | undefined;
    let nextId = 1;
    async function rpc<T = any>(method: string, params2?: unknown, extraHeaders: Record<string, string> = {}, retried = false): Promise<{ status: number; body: T; headers: Headers }> {
      const res = await app.request(`${PUBLIC_URL}/mcp`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${accessToken}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          ...(sessionId ? { "mcp-session-id": sessionId } : {}),
          ...extraHeaders,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, ...(params2 !== undefined ? { params: params2 } : {}) }),
      });
      // 実際のホストと同じく、アクセストークンが切れていたらリフレッシュしてやり直す
      if (res.status === 401 && !retried) {
        const r = await token({ grant_type: "refresh_token", refresh_token: refreshToken, client_id: client.client_id });
        if (r.status === 200) {
          accessToken = r.body.access_token;
          refreshToken = r.body.refresh_token;
          return rpc(method, params2, extraHeaders, true);
        }
      }
      const sid = res.headers.get("mcp-session-id");
      if (sid) sessionId = sid;
      const text = await res.text();
      return { status: res.status, body: (text ? JSON.parse(text) : null) as T, headers: res.headers };
    }
    await rpc("initialize", {
      protocolVersion: "2025-11-25",
      capabilities: opts2.ui === false ? {} : { extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } } },
      clientInfo: { name: "test-host", version: "1" },
    });
    async function tool<T = any>(name: string, args: Record<string, unknown> = {}) {
      const r = await rpc("tools/call", { name, arguments: args });
      if (r.status !== 200) return { ok: false, status: r.status, error: r.body?.error, raw: r } as any;
      const sc = r.body.result?.structuredContent;
      return { ...(sc ?? { ok: false, error: r.body.error }), text: r.body.result?.content?.[0]?.text, raw: r } as T & { text: string; raw: typeof r };
    }
    return {
      clientId: client.client_id,
      rpc,
      tool,
      get accessToken() {
        return accessToken;
      },
      get refreshToken() {
        return refreshToken;
      },
      setTokens(a: string, r: string) {
        accessToken = a;
        refreshToken = r;
      },
    };
  }

  async function token(form: Record<string, string>) {
    const res = await app.request(`${PUBLIC_URL}/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(form).toString(),
    });
    return { status: res.status, body: (await res.json()) as any };
  }

  async function flushOutbox() {
    return processOutbox(ctx(), fetcher, new SecretBox(config.secretKey));
  }

  return {
    app,
    db,
    clock,
    config,
    mail,
    webhooks,
    ctx,
    browser,
    signup,
    connectHost,
    token,
    flushOutbox,
    lastCode,
    setWebhookHandler(h: (req: Request) => Promise<Response>) {
      webhookHandler = h;
    },
    get wakes() {
      return wakes;
    },
  };
}

export const ALL = [
  "profile:read",
  "connections:read",
  "context:read",
  "policy:read",
  "context:write",
  "project:bind",
  "connections:write",
  "context:share",
  "policy:write",
  "events:manage",
];
