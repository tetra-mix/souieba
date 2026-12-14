/**
 * MCP ホスト向けの OAuth 2.1 認可サーバとリソースサーバ（Remote MCP）。
 * Souieba が Resource Server、MCP ホスト（ChatGPT・Claude など）が OAuth Client。友人同士の接続とは別物。
 *  - Authorization Code + PKCE（S256 のみ）、resource パラメータ（RFC 8707）で audience を /mcp に固定
 *  - クライアント登録は Dynamic Client Registration（RFC 7591）と Client ID Metadata Document
 *  - アクセストークンは不透明な値（ハッシュだけを保存）で 1 時間。リフレッシュトークンは使うたびに入れ替え、使い回しを見つけたら系列ごと失効
 *  - Protected Resource Metadata（RFC 9728）と Authorization Server Metadata（RFC 8414）を公開
 */
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { agentConnections, oauthClients, oauthCodes, oauthTokens } from "../db/schema.ts";
import { b64url, newId, newSecret, sha256, sha256Bytes, timingSafeEqual } from "../lib/crypto.ts";
import { DAY_MS, HOUR_MS, MINUTE_MS, isoAfter } from "../lib/time.ts";
import { isPublicHostname } from "../net.ts";
import { activeAccount, personOfAccount } from "../services/account.ts";
import { recordActivity } from "../services/activity.ts";
import { audit } from "../services/audit.ts";
import type { Ctx, Principal } from "../services/context.ts";
import { checkName } from "../services/safety.ts";

export const SCOPES = {
  "profile:read": { label: "プロフィールを見る", write: false },
  "connections:read": { label: "友だちとグループを見る", write: false },
  "context:read": { label: "届いた近況を受け取る", write: false },
  "policy:read": { label: "共有設定を見る", write: false },
  "context:write": { label: "近況を送る・撤回する", write: true },
  "project:bind": { label: "会話をプロジェクトに紐づける", write: true },
  "profile:write": { label: "表示名・ユーザー名・見つかり方を変える", write: true },
  "connections:write": { label: "フレンド申請・承認・ブロック、グループの操作、招待", write: true },
  "policy:write": { label: "共有設定・プロジェクトを変える（すぐ適用されます）", write: true },
  "events:manage": { label: "新着の通知（Webhook）を購読する", write: true },
} as const;
export type Scope = keyof typeof SCOPES;
export const ALL_SCOPES = Object.keys(SCOPES) as Scope[];
export const READ_SCOPES = ALL_SCOPES.filter((s) => !SCOPES[s].write);

const ACCESS_TTL_MS = HOUR_MS;
const REFRESH_TTL_MS = 30 * DAY_MS;
const CODE_TTL_MS = 5 * MINUTE_MS;
const CIMD_TTL_MS = DAY_MS;
const MAX_REDIRECT_URIS = 10;

export class OAuthError extends Error {
  constructor(
    readonly error: string,
    readonly description: string,
    readonly status: 400 | 401 | 403 = 400,
  ) {
    super(description);
  }
}

export function protectedResourceMetadata(ctx: Ctx) {
  return {
    resource: ctx.config.mcpUrl,
    authorization_servers: [ctx.config.publicUrl],
    scopes_supported: ALL_SCOPES,
    bearer_methods_supported: ["header"],
    resource_name: "Souieba",
    resource_documentation: "https://tetra-mix.github.io/souieba/",
  };
}

export function authorizationServerMetadata(ctx: Ctx) {
  const u = ctx.config.publicUrl;
  return {
    issuer: u,
    authorization_endpoint: `${u}/oauth/authorize`,
    token_endpoint: `${u}/oauth/token`,
    registration_endpoint: `${u}/oauth/register`,
    revocation_endpoint: `${u}/oauth/revoke`,
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    revocation_endpoint_auth_methods_supported: ["none"],
    scopes_supported: ALL_SCOPES,
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
    service_documentation: "https://tetra-mix.github.io/souieba/",
  };
}

// ---- クライアント ----

const LOOPBACK_HOSTS = ["127.0.0.1", "[::1]", "localhost"];

/**
 * 認可要求の redirect_uri が、登録したものと合うか。ループバックの http（http://localhost/callback など）は、
 * ポートを省いて登録しておけば、どのポートでも受ける（RFC 8252 7.3。手元のアプリは空いているポートで待ち受けるため）
 */
function redirectUriMatches(registered: string[], requested: string): boolean {
  if (registered.includes(requested)) return true;
  let req: URL;
  try {
    req = new URL(requested);
  } catch {
    return false;
  }
  if (req.protocol !== "http:" || !LOOPBACK_HOSTS.includes(req.hostname)) return false;
  return registered.some((r) => {
    try {
      const u = new URL(r);
      return u.protocol === "http:" && LOOPBACK_HOSTS.includes(u.hostname) && u.port === "" && u.hostname === req.hostname && u.pathname === req.pathname && u.search === req.search;
    } catch {
      return false;
    }
  });
}

/**
 * アプリ独自のスキームは許可リストで受ける。RFC 8252 7.1 の逆ドメイン（com.example.app: のように . を含む）か、
 * 実在する AI ホストのスキームだけ。OS のプロトコルハンドラ（ms-msdt:・search-ms: など）を起動させないため
 */
const KNOWN_APP_SCHEMES = new Set(["cursor:", "vscode:", "vscode-insiders:", "windsurf:"]);
const isAppScheme = (protocol: string) =>
  KNOWN_APP_SCHEMES.has(protocol) || (/^[a-z][a-z0-9-]*(?:\.[a-z0-9-]+)+:$/.test(protocol) && !protocol.startsWith("ms-"));

/** 同意画面に出す戻り先。https・ループバックはホスト、アプリ独自のスキームはスキームとホスト・パスまで出す（ホストだけでは偽れる） */
export function redirectTarget(raw: string): { redirectHost: string; redirectApp: boolean } {
  const u = new URL(raw);
  if (u.protocol === "https:" || u.protocol === "http:") return { redirectHost: u.host, redirectApp: false };
  return { redirectHost: `${u.protocol}${u.host ? `//${u.host}` : ""}${u.pathname}`, redirectApp: true };
}

/**
 * リダイレクト先。https、手元のアプリ用のループバック（http://127.0.0.1 など）、
 * またはデスクトップ・モバイルのアプリ独自のスキーム（cursor://… や com.example.app:/callback。RFC 8252 7.1）
 */
function validRedirectUri(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.hash || u.username || u.password) return false;
  if (u.protocol === "https:") return true;
  if (u.protocol === "http:") return LOOPBACK_HOSTS.includes(u.hostname);
  return isAppScheme(u.protocol);
}

const RegistrationSchema = z.object({
  redirect_uris: z.array(z.string().max(2000)).min(1).max(MAX_REDIRECT_URIS),
  client_name: z.string().max(200).optional(),
  token_endpoint_auth_method: z.string().optional(),
  grant_types: z.array(z.string()).optional(),
  response_types: z.array(z.string()).optional(),
  scope: z.string().optional(),
});

function clientName(raw: string | undefined, fallback: string): string {
  if (!raw) return fallback;
  const r = checkName(raw, 80);
  return r.ok ? r.text : fallback;
}

/** Dynamic Client Registration（公開クライアントだけ） */
export function registerClient(ctx: Ctx, body: unknown) {
  const parsed = RegistrationSchema.safeParse(body);
  if (!parsed.success) throw new OAuthError("invalid_client_metadata", "クライアントの情報が不正です");
  const m = parsed.data;
  // token_endpoint_auth_method・grant_types・response_types は、対応するものに置き換えて返す（RFC 7591 3.2.1。
  // client_secret_basic などを求めるホストも多いが、返した none に従ってくれる。秘密を送ってきても公開クライアントとして扱う）
  if (m.grant_types && !m.grant_types.includes("authorization_code")) throw new OAuthError("invalid_client_metadata", "authorization_code が要ります");
  if (m.response_types && !m.response_types.includes("code")) throw new OAuthError("invalid_client_metadata", "response_type は code だけです");
  if (!m.redirect_uris.every(validRedirectUri)) throw new OAuthError("invalid_redirect_uri", "redirect_uri は https・ループバックの http・アプリ独自のスキームのどれかにしてください");
  const id = newId("cli");
  const name = clientName(m.client_name, "名前のない AI ホスト");
  const now = ctx.now;
  ctx.db
    .insert(oauthClients)
    .values({ id, kind: "dcr", name, redirectUris: JSON.stringify(m.redirect_uris), createdAt: now.toISOString() })
    .run();
  return {
    client_id: id,
    client_id_issued_at: Math.floor(now.getTime() / 1000),
    client_name: name,
    redirect_uris: m.redirect_uris,
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
  };
}

const CimdSchema = z.object({
  client_id: z.string(),
  client_name: z.string().max(200).optional(),
  redirect_uris: z.array(z.string().max(2000)).min(1).max(MAX_REDIRECT_URIS),
  token_endpoint_auth_method: z.string().optional(),
  token_endpoint_auth_methods_supported: z.array(z.string()).optional(),
});

/**
 * 公開クライアント（token_endpoint_auth_method: none）として使えるか。
 * ChatGPT のように、既定は private_key_jwt でも、対応する方式に none を挙げている文書は受け入れる
 * （このサーバのメタデータは none だけを挙げるので、クライアントは none を選ぶ）。
 */
function cimdAllowsNone(doc: z.infer<typeof CimdSchema>): boolean {
  if (!doc.token_endpoint_auth_method || doc.token_endpoint_auth_method === "none") return true;
  return doc.token_endpoint_auth_methods_supported?.includes("none") ?? false;
}

const CIMD_MAX_BYTES = 10_000;

/** 本文を上限まで読む。超えたら読むのをやめて null（大きな応答でメモリを使い切らないように） */
async function readLimited(res: Response, max: number): Promise<string | null> {
  const declared = Number(res.headers.get("content-length") ?? "0");
  if (declared > max) {
    await res.body?.cancel();
    return null;
  }
  const reader = res.body!.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const buf = new Uint8Array(size);
  let off = 0;
  for (const c of chunks) {
    buf.set(c, off);
    off += c.byteLength;
  }
  return new TextDecoder().decode(buf);
}

function isCimdId(clientId: string): boolean {
  try {
    const u = new URL(clientId);
    return u.protocol === "https:" && u.pathname !== "/" && !u.hash && !u.username && isPublicHostname(u.hostname);
  } catch {
    return false;
  }
}

/** クライアントを引く。Client ID Metadata Document（client_id が https の URL）は取得して1日キャッシュする */
export async function getClient(ctx: Ctx, clientId: string, fetcher: typeof fetch) {
  const row = ctx.db.select().from(oauthClients).where(eq(oauthClients.id, clientId)).get();
  const fresh = row && (row.kind === "dcr" || (row.fetchedAt && row.fetchedAt > new Date(ctx.now.getTime() - CIMD_TTL_MS).toISOString()));
  if (fresh) return { id: row.id, name: row.name, redirectUris: JSON.parse(row.redirectUris) as string[] };
  if (!isCimdId(clientId)) return null;
  let doc: z.infer<typeof CimdSchema>;
  try {
    // Workers は redirect: "error" に対応していないので "manual" にする。リダイレクト（3xx）は ok にならず、下で断る
    const res = await fetcher(clientId, { redirect: "manual", headers: { accept: "application/json" }, signal: AbortSignal.timeout(5000) });
    if (!res.ok || !res.body) return null;
    const text = await readLimited(res, CIMD_MAX_BYTES);
    if (text === null) return null;
    const parsed = CimdSchema.safeParse(JSON.parse(text));
    if (!parsed.success) return null;
    doc = parsed.data;
  } catch {
    return null;
  }
  if (doc.client_id !== clientId || !doc.redirect_uris.every(validRedirectUri)) return null;
  if (!cimdAllowsNone(doc)) return null;
  const name = clientName(doc.client_name, new URL(clientId).hostname);
  const now = ctx.now.toISOString();
  ctx.db
    .insert(oauthClients)
    .values({ id: clientId, kind: "cimd", name, redirectUris: JSON.stringify(doc.redirect_uris), createdAt: now, fetchedAt: now })
    .onConflictDoUpdate({ target: oauthClients.id, set: { name, redirectUris: JSON.stringify(doc.redirect_uris), fetchedAt: now } })
    .run();
  return { id: clientId, name, redirectUris: doc.redirect_uris };
}

// ---- 認可 ----

export type AuthorizeParams = {
  response_type?: string;
  client_id?: string;
  redirect_uri?: string;
  scope?: string;
  state?: string;
  code_challenge?: string;
  code_challenge_method?: string;
  resource?: string;
};

/** resource は /mcp（またはオリジン）だけ。省略されたら /mcp とみなす */
function normalizeResource(ctx: Ctx, resource: string | undefined): string | null {
  if (!resource) return ctx.config.mcpUrl;
  const r = resource.replace(/\/$/, "");
  return r === ctx.config.mcpUrl || r === ctx.config.publicUrl ? ctx.config.mcpUrl : null;
}

function parseScopes(raw: string | undefined): Scope[] {
  // 省略されたら、全部を同意画面に出す（書き込みは画面で外せる）
  if (!raw?.trim()) return [...ALL_SCOPES];
  const requested = raw.split(/\s+/).filter(Boolean);
  const known = requested.filter((s): s is Scope => s in SCOPES);
  // openid・offline_access など知らないものだけなら、省略と同じに扱う
  if (known.length === 0) return [...ALL_SCOPES];
  return ALL_SCOPES.filter((s) => known.includes(s));
}

/**
 * 認可要求を確かめる。redirect_uri が確かめられないときは、リダイレクトせずに画面でエラーを出す（オープンリダイレクトを防ぐ）。
 * 確かめられたあとのエラーは redirect（error=...）で返す
 */
export async function checkAuthorize(ctx: Ctx, p: AuthorizeParams, fetcher: typeof fetch) {
  if (!p.client_id) throw new OAuthError("invalid_request", "client_id がありません");
  const client = await getClient(ctx, p.client_id, fetcher);
  if (!client) throw new OAuthError("invalid_client", "AI ホスト（クライアント）を確認できませんでした");
  if (!p.redirect_uri || !redirectUriMatches(client.redirectUris, p.redirect_uri)) throw new OAuthError("invalid_request", "redirect_uri が登録と違います");
  const fail = (error: string, description: string) => ({ ok: false as const, redirect: errorRedirect(ctx, p, error, description) });
  if (p.response_type !== "code") return fail("unsupported_response_type", "response_type は code だけです");
  if (!p.code_challenge || p.code_challenge_method !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(p.code_challenge)) {
    return fail("invalid_request", "PKCE（S256）が必要です");
  }
  const resource = normalizeResource(ctx, p.resource);
  if (!resource) return fail("invalid_target", "resource が不正です");
  if (p.state && p.state.length > 1000) return fail("invalid_request", "state が長すぎます");
  return { ok: true as const, client: { id: client.id, name: client.name }, redirectUri: p.redirect_uri, scopes: parseScopes(p.scope), resource };
}

function errorRedirect(ctx: Ctx, p: AuthorizeParams, error: string, description: string): string {
  const u = new URL(p.redirect_uri!);
  u.searchParams.set("error", error);
  u.searchParams.set("error_description", description);
  if (p.state) u.searchParams.set("state", p.state);
  u.searchParams.set("iss", ctx.config.publicUrl);
  return u.toString();
}

/** 同意画面の結果。承認なら認可コードを発行してリダイレクト先を返す */
export async function decideAuthorize(ctx: Ctx, accountId: string, p: AuthorizeParams, approve: boolean, chosen: string[], fetcher: typeof fetch) {
  const checked = await checkAuthorize(ctx, p, fetcher);
  if (!checked.ok) return checked.redirect;
  if (!approve) return errorRedirect(ctx, p, "access_denied", "利用者が拒否しました");
  // 画面で選んだもののうち、要求されたものだけ。読み取りは常に含める（受け取りに要る）
  const scopes = checked.scopes.filter((s) => !SCOPES[s].write || chosen.includes(s));
  if (scopes.length === 0) return errorRedirect(ctx, p, "invalid_scope", "許可がありません");
  const code = newSecret("code");
  ctx.db
    .insert(oauthCodes)
    .values({
      codeHash: await sha256(code),
      clientId: checked.client.id,
      accountId,
      redirectUri: checked.redirectUri,
      codeChallenge: p.code_challenge!,
      scope: scopes.join(" "),
      resource: checked.resource,
      createdAt: ctx.now.toISOString(),
      expiresAt: isoAfter(ctx.now, CODE_TTL_MS),
    })
    .run();
  const person = personOfAccount(ctx, accountId);
  audit(ctx, { actorId: person?.id ?? null, action: "oauth.authorize", target: checked.client.id, reason: scopes.join(" ") });
  const u = new URL(checked.redirectUri);
  u.searchParams.set("code", code);
  if (p.state) u.searchParams.set("state", p.state);
  u.searchParams.set("iss", ctx.config.publicUrl);
  return u.toString();
}

// ---- トークン ----

async function pkceMatches(verifier: string, challenge: string): Promise<boolean> {
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false;
  return timingSafeEqual(b64url(await sha256Bytes(new TextEncoder().encode(verifier))), challenge);
}

async function issueTokens(ctx: Ctx, connectionId: string, familyId: string, scope: string, resource: string) {
  const access = newSecret("sat");
  const refresh = newSecret("srt");
  const now = ctx.now.toISOString();
  ctx.db
    .insert(oauthTokens)
    .values([
      { tokenHash: await sha256(access), kind: "access", connectionId, familyId, scope, resource, createdAt: now, expiresAt: isoAfter(ctx.now, ACCESS_TTL_MS) },
      { tokenHash: await sha256(refresh), kind: "refresh", connectionId, familyId, scope, resource, createdAt: now, expiresAt: isoAfter(ctx.now, REFRESH_TTL_MS) },
    ])
    .run();
  return { access_token: access, token_type: "Bearer", expires_in: ACCESS_TTL_MS / 1000, refresh_token: refresh, scope };
}

function revokeFamily(ctx: Ctx, familyId: string) {
  ctx.db.update(oauthTokens).set({ revokedAt: ctx.now.toISOString() }).where(and(eq(oauthTokens.familyId, familyId), isNull(oauthTokens.revokedAt))).run();
}

export async function tokenRequest(ctx: Ctx, form: Record<string, string>, fetcher: typeof fetch) {
  const grant = form.grant_type;
  if (grant === "authorization_code") {
    const { code, redirect_uri, client_id, code_verifier } = form;
    if (!code || !redirect_uri || !client_id || !code_verifier) throw new OAuthError("invalid_request", "パラメータが足りません");
    const row = ctx.db
      .select()
      .from(oauthCodes)
      .where(eq(oauthCodes.codeHash, await sha256(code)))
      .get();
    if (!row || row.expiresAt <= ctx.now.toISOString()) throw new OAuthError("invalid_grant", "認可コードが無効です");
    if (row.consumedAt) {
      // 2回目の使用は盗用とみなし、そのコードから出したトークンを失効させる
      revokeFamily(ctx, `fam_${row.codeHash}`);
      throw new OAuthError("invalid_grant", "認可コードは使用済みです");
    }
    ctx.db.update(oauthCodes).set({ consumedAt: ctx.now.toISOString() }).where(eq(oauthCodes.codeHash, row.codeHash)).run();
    if (row.clientId !== client_id || row.redirectUri !== redirect_uri) throw new OAuthError("invalid_grant", "認可コードが無効です");
    if (!(await pkceMatches(code_verifier, row.codeChallenge))) throw new OAuthError("invalid_grant", "code_verifier が一致しません");
    if (form.resource && normalizeResource(ctx, form.resource) !== row.resource) throw new OAuthError("invalid_target", "resource が一致しません");
    if (!(await getClient(ctx, client_id, fetcher))) throw new OAuthError("invalid_client", "クライアントが無効です");
    const person = activeAccount(ctx, row.accountId) ? personOfAccount(ctx, row.accountId) : undefined;
    if (!person) throw new OAuthError("invalid_grant", "アカウントが無効です");
    const connectionId = upsertConnection(ctx, row.accountId, client_id, row.scope);
    audit(ctx, { actorId: person.id, action: "oauth.token", target: connectionId });
    return issueTokens(ctx, connectionId, `fam_${row.codeHash}`, row.scope, row.resource);
  }
  if (grant === "refresh_token") {
    const { refresh_token, client_id } = form;
    if (!refresh_token || !client_id) throw new OAuthError("invalid_request", "パラメータが足りません");
    const row = ctx.db
      .select()
      .from(oauthTokens)
      .where(and(eq(oauthTokens.tokenHash, await sha256(refresh_token)), eq(oauthTokens.kind, "refresh")))
      .get();
    if (!row || row.revokedAt || row.expiresAt <= ctx.now.toISOString()) throw new OAuthError("invalid_grant", "リフレッシュトークンが無効です");
    const conn = ctx.db.select().from(agentConnections).where(eq(agentConnections.id, row.connectionId)).get();
    if (!conn || conn.revokedAt || conn.clientId !== client_id || !activeAccount(ctx, conn.accountId)) throw new OAuthError("invalid_grant", "リフレッシュトークンが無効です");
    if (row.usedAt) {
      // 入れ替え済みのトークンがまた使われた。盗まれた可能性があるので系列ごと失効させる
      revokeFamily(ctx, row.familyId);
      throw new OAuthError("invalid_grant", "リフレッシュトークンは使用済みです");
    }
    ctx.db.update(oauthTokens).set({ usedAt: ctx.now.toISOString() }).where(eq(oauthTokens.tokenHash, row.tokenHash)).run();
    // scope は狭めることだけできる
    let scope = row.scope;
    if (form.scope) {
      // 最初の要求と同じ scope を送り直すホストが多いので、許可済みでないもの（画面で外したもの・知らないもの）は黙って除く
      const granted = row.scope.split(" ");
      const asked = form.scope.split(/\s+/).filter((s) => granted.includes(s));
      if (asked.length > 0) scope = asked.join(" ");
    }
    if (form.resource && normalizeResource(ctx, form.resource) !== row.resource) throw new OAuthError("invalid_target", "resource が一致しません");
    return issueTokens(ctx, row.connectionId, row.familyId, scope, row.resource);
  }
  throw new OAuthError("unsupported_grant_type", "未対応の grant_type です");
}

function upsertConnection(ctx: Ctx, accountId: string, clientId: string, scope: string): string {
  const now = ctx.now.toISOString();
  const existing = ctx.db
    .select()
    .from(agentConnections)
    .where(and(eq(agentConnections.accountId, accountId), eq(agentConnections.clientId, clientId)))
    .get();
  if (existing) {
    // 同意し直したら、前の同意で出したトークンは使えなくする（権限を狭めて同意し直したとき、古いトークンに広い権限が残らないように）
    ctx.db
      .update(oauthTokens)
      .set({ revokedAt: now })
      .where(and(eq(oauthTokens.connectionId, existing.id), isNull(oauthTokens.revokedAt)))
      .run();
    ctx.db.update(agentConnections).set({ scope, revokedAt: null, lastUsedAt: now }).where(eq(agentConnections.id, existing.id)).run();
    return existing.id;
  }
  const id = newId("agc");
  ctx.db.insert(agentConnections).values({ id, accountId, clientId, scope, createdAt: now, lastUsedAt: now }).run();
  return id;
}

/** RFC 7009。知らないトークンでも 200 を返す */
export async function revokeToken(ctx: Ctx, form: Record<string, string>) {
  if (!form.token) return;
  const row = ctx.db
    .select()
    .from(oauthTokens)
    .where(eq(oauthTokens.tokenHash, await sha256(form.token)))
    .get();
  if (!row) return;
  const conn = ctx.db.select().from(agentConnections).where(eq(agentConnections.id, row.connectionId)).get();
  if (form.client_id && conn?.clientId !== form.client_id) return;
  if (row.kind === "refresh") revokeFamily(ctx, row.familyId);
  else ctx.db.update(oauthTokens).set({ revokedAt: ctx.now.toISOString() }).where(eq(oauthTokens.tokenHash, row.tokenHash)).run();
}

/** Remote MCP のアクセストークンを確かめ、本人を返す。だめなら null */
export async function authenticateBearer(ctx: Ctx, header: string | undefined): Promise<Principal | null> {
  const m = /^Bearer\s+(sat_[A-Za-z0-9_-]{30,})\s*$/i.exec(header ?? "");
  if (!m) return null;
  const row = ctx.db
    .select()
    .from(oauthTokens)
    .where(and(eq(oauthTokens.tokenHash, await sha256(m[1]!)), eq(oauthTokens.kind, "access")))
    .get();
  if (!row || row.revokedAt || row.expiresAt <= ctx.now.toISOString() || row.resource !== ctx.config.mcpUrl) return null;
  const conn = ctx.db.select().from(agentConnections).where(eq(agentConnections.id, row.connectionId)).get();
  if (!conn || conn.revokedAt) return null;
  const person = activeAccount(ctx, conn.accountId) ? personOfAccount(ctx, conn.accountId) : undefined;
  if (!person) return null;
  // 最終利用と使った日の記録は1分に1回まで（書き込みを減らす）。日付が変わったら1分以内でも記録する
  const now = ctx.now.toISOString();
  if (!conn.lastUsedAt || conn.lastUsedAt < new Date(ctx.now.getTime() - MINUTE_MS).toISOString() || conn.lastUsedAt.slice(0, 10) !== now.slice(0, 10)) {
    ctx.db.update(agentConnections).set({ lastUsedAt: now }).where(eq(agentConnections.id, conn.id)).run();
    recordActivity(ctx, conn.accountId);
  }
  // トークンの scope と、接続に今許可されている scope の両方にあるものだけ
  const allowed = new Set(conn.scope.split(" "));
  const scopes = new Set(row.scope.split(" ").filter((x) => allowed.has(x)));
  return { accountId: conn.accountId, personId: person.id, connectionId: conn.id, scopes, via: "mcp" };
}

export function wwwAuthenticate(ctx: Ctx, extra?: { error: string; scope?: string }): string {
  const parts = [`resource_metadata="${ctx.config.publicUrl}/.well-known/oauth-protected-resource/mcp"`];
  parts.push(`scope="${extra?.scope ?? ALL_SCOPES.join(" ")}"`);
  if (extra) parts.push(`error="${extra.error}"`);
  return `Bearer ${parts.join(", ")}`;
}

