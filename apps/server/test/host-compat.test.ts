/**
 * いろいろな MCP ホスト（AI エージェント・ハーネス）の、仕様からすこし外れた振る舞いでもつながること。
 */
import { createHash, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { redirectTarget } from "../src/auth/oauth.ts";
import { edgeGuard, isDynamicPath } from "../src/edge.ts";
import { PUBLIC_URL, harness } from "./support/harness.ts";

const pkce = () => {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
};

async function register(h: ReturnType<typeof harness>, body: Record<string, unknown>) {
  const res = await h.app.request(`${PUBLIC_URL}/oauth/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as any };
}

/** DCR → 同意 → 認可コードまで。トークンの取り方はテストごとに変える */
async function authorize(h: ReturnType<typeof harness>, regBody: Record<string, unknown>, redirect_uri: string, scope = "") {
  const reg = await register(h, regBody);
  expect(reg.status).toBe(201);
  const a = await h.signup("あおい");
  const { verifier, challenge } = pkce();
  const params = { response_type: "code", client_id: reg.body.client_id, redirect_uri, scope, state: "s", code_challenge: challenge, code_challenge_method: "S256" };
  const check = await a.api("POST", "/api/oauth/check", { params });
  expect(check.status).toBe(200);
  const d = await a.api("POST", "/api/oauth/decide", { params, approve: true, scopes: ["context:write"] });
  expect(d.status).toBe(200);
  const code = new URL(d.body.data.redirect).searchParams.get("code")!;
  return { clientId: reg.body.client_id as string, code, verifier, a };
}

describe("OAuth の互換", () => {
  it("client_secret_basic を求める DCR も受け、none に置き換えて返す。トークンは Basic ヘッダの client_id で取れる", async () => {
    const h = harness();
    const { clientId, code, verifier } = await authorize(
      h,
      { redirect_uris: ["https://host.example.com/cb"], token_endpoint_auth_method: "client_secret_basic", grant_types: ["authorization_code", "refresh_token", "client_credentials"] },
      "https://host.example.com/cb",
    );
    const res = await h.app.request(`${PUBLIC_URL}/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", authorization: `Basic ${btoa(`${encodeURIComponent(clientId)}:anything`)}` },
      body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: "https://host.example.com/cb", code_verifier: verifier }).toString(),
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).access_token).toMatch(/^sat_/);
  });

  it("DCR の応答は none と、対応する grant_types だけを返す", async () => {
    const h = harness();
    const r = await register(h, { redirect_uris: ["https://host.example.com/cb"], token_endpoint_auth_method: "client_secret_post" });
    expect(r.status).toBe(201);
    expect(r.body.token_endpoint_auth_method).toBe("none");
    expect(r.body.grant_types).toEqual(["authorization_code", "refresh_token"]);
    // authorization_code を使わないクライアントは断る
    expect((await register(h, { redirect_uris: ["https://host.example.com/cb"], grant_types: ["client_credentials"] })).status).toBe(400);
  });

  it("トークン要求を JSON で送っても受ける", async () => {
    const h = harness();
    const { clientId, code, verifier } = await authorize(h, { redirect_uris: ["https://host.example.com/cb"] }, "https://host.example.com/cb");
    const res = await h.app.request(`${PUBLIC_URL}/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ grant_type: "authorization_code", code, redirect_uri: "https://host.example.com/cb", client_id: clientId, code_verifier: verifier }),
    });
    expect(res.status).toBe(200);
  });

  it("アプリ独自のスキーム（cursor:// など）の redirect_uri を受け、危ないスキームは断る", async () => {
    const h = harness();
    expect((await register(h, { redirect_uris: ["cursor://anysphere.cursor-mcp/oauth/callback"] })).status).toBe(201);
    expect((await register(h, { redirect_uris: ["com.example.app:/oauth/callback"] })).status).toBe(201);
    expect((await register(h, { redirect_uris: ["vscode://anthropic.claude/cb"] })).status).toBe(201);
    // 許可リストにないもの（OS のプロトコルハンドラなど）は断る
    for (const bad of ["javascript:alert(1)", "data:text/html,x", "file:///etc/passwd", "http://evil.example.com/cb", "ms-msdt:/id?x", "search-ms:query=x", "shell:startup", "evil://claude.ai/cb", "ms-office.cmd:/x"]) {
      expect((await register(h, { redirect_uris: [bad] })).status).toBe(400);
    }
  });

  it("同意画面の戻り先は、アプリ独自のスキームならスキームとパスまで出す", () => {
    expect(redirectTarget("https://claude.ai/api/mcp/auth_callback")).toEqual({ redirectHost: "claude.ai", redirectApp: false });
    expect(redirectTarget("cursor://anysphere.cursor-mcp/oauth/callback")).toEqual({ redirectHost: "cursor://anysphere.cursor-mcp/oauth/callback", redirectApp: true });
    expect(redirectTarget("com.example.app:/oauth/callback")).toEqual({ redirectHost: "com.example.app:/oauth/callback", redirectApp: true });
  });

  it("リフレッシュで、許可していない scope を送り直しても断らずに除く", async () => {
    const h = harness();
    const { clientId, code, verifier } = await authorize(h, { redirect_uris: ["https://host.example.com/cb"] }, "https://host.example.com/cb", "context:read context:write policy:write offline_access");
    const t = await h.token({ grant_type: "authorization_code", code, redirect_uri: "https://host.example.com/cb", client_id: clientId, code_verifier: verifier });
    expect(t.status).toBe(200);
    expect(t.body.scope.split(" ")).not.toContain("policy:write");
    const r = await h.token({ grant_type: "refresh_token", refresh_token: t.body.refresh_token, client_id: clientId, scope: "context:read context:write policy:write offline_access" });
    expect(r.status).toBe(200);
    expect(r.body.scope).toBe("context:read context:write");
  });

  it("知らない scope（openid など）だけを求められたら、省略と同じく全部を同意画面に出す", async () => {
    const h = harness();
    const reg = await register(h, { redirect_uris: ["https://host.example.com/cb"] });
    const a = await h.signup("あおい");
    const { challenge } = pkce();
    const check = await a.api("POST", "/api/oauth/check", {
      params: { response_type: "code", client_id: reg.body.client_id, redirect_uri: "https://host.example.com/cb", scope: "openid offline_access", code_challenge: challenge, code_challenge_method: "S256" },
    });
    expect(check.body.data.scopes.map((s: any) => s.scope)).toContain("context:write");
  });
});

describe("HTTP の互換", () => {
  it("ブラウザの中のクライアントのため、/mcp・/oauth・メタデータで CORS を返す", async () => {
    const h = harness();
    const pre = await h.app.request(`${PUBLIC_URL}/mcp`, {
      method: "OPTIONS",
      headers: { origin: "https://inspector.example.com", "access-control-request-method": "POST", "access-control-request-headers": "authorization, content-type, mcp-protocol-version" },
    });
    expect(pre.status).toBe(204);
    expect(pre.headers.get("access-control-allow-origin")).toBe("*");
    expect(pre.headers.get("access-control-allow-headers")?.toLowerCase()).toContain("mcp-protocol-version");
    const meta = await h.app.request(`${PUBLIC_URL}/.well-known/oauth-authorization-server`, { headers: { origin: "https://inspector.example.com" } });
    expect(meta.headers.get("access-control-allow-origin")).toBe("*");
    // Web 画面の API には CORS を付けない
    const api = await h.app.request(`${PUBLIC_URL}/api/config`, { headers: { origin: "https://inspector.example.com" } });
    expect(api.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("トークンなしの /mcp の 401 は、入口で CORS 付きで返す。bearer の大小文字は問わない", () => {
    const req = (auth?: string) =>
      new Request(`${PUBLIC_URL}/mcp`, { method: "POST", headers: { "cf-connecting-ip": "203.0.113.5", ...(auth ? { authorization: auth } : {}) } });
    const r = edgeGuard(req(), PUBLIC_URL)!;
    expect(r.status).toBe(401);
    expect(r.headers.get("access-control-allow-origin")).toBe("*");
    expect(r.headers.get("access-control-expose-headers")).toContain("WWW-Authenticate");
    expect(edgeGuard(req("bearer sat_abc"), PUBLIC_URL)).toBeNull();
  });

  it("メタデータの別の置き場所・/mcp/・openid-configuration を、画面の HTML でなく JSON で返す", async () => {
    const h = harness();
    for (const p of ["/.well-known/oauth-authorization-server/mcp", "/.well-known/openid-configuration", "/mcp/"]) expect(isDynamicPath(p)).toBe(true);
    const asm = await h.app.request(`${PUBLIC_URL}/.well-known/oauth-authorization-server/mcp`);
    expect(((await asm.json()) as any).issuer).toBe(PUBLIC_URL);
    const oidc = await h.app.request(`${PUBLIC_URL}/.well-known/openid-configuration`);
    expect(oidc.status).toBe(404);
    expect(oidc.headers.get("content-type")).toContain("application/json");
  });
});

describe("MCP の互換", () => {
  it("末尾に / の付いた /mcp・小文字の bearer・2024-11-05 の initialize で使える", async () => {
    const h = harness();
    const a = await h.signup("あおい");
    const host = await h.connectHost(a, { ui: false });
    const res = await h.app.request(`${PUBLIC_URL}/mcp/`, {
      method: "POST",
      headers: { authorization: `bearer ${host.accessToken}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "old", version: "1" } } }),
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).result.protocolVersion).toBe("2024-11-05");
  });

  it("知らない MCP-Protocol-Version ヘッダでも答える。logging/setLevel・completion/complete も失敗にしない", async () => {
    const h = harness();
    const a = await h.signup("あおい");
    const host = await h.connectHost(a, { ui: false });
    const list = await host.rpc("tools/list", {}, { "mcp-protocol-version": "2099-01-01" });
    expect(list.body.result.tools.length).toBeGreaterThan(0);
    expect((await host.rpc("logging/setLevel", { level: "info" })).body.result).toEqual({});
    expect((await host.rpc("completion/complete", { ref: { type: "ref/prompt", name: "setup" }, argument: { name: "x", value: "" } })).body.result.completion.values).toEqual([]);
  });

  it("バッチ（配列）で送られたメッセージに、配列で答える", async () => {
    const h = harness();
    const a = await h.signup("あおい");
    const host = await h.connectHost(a, { ui: false });
    const res = await h.app.request(`${PUBLIC_URL}/mcp`, {
      method: "POST",
      headers: { authorization: `Bearer ${host.accessToken}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify([
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", id: 1, method: "ping" },
        { jsonrpc: "2.0", id: 2, method: "tools/list" },
      ]),
    });
    const body = (await res.json()) as any[];
    expect(body.map((b) => b.id)).toEqual([1, 2]);
    expect(body[1].result.tools.length).toBeGreaterThan(0);
  });

  it("バッチのレート制限はメッセージの数で数え、scope の不足はそのメッセージだけのエラーにする", async () => {
    const h = harness();
    const a = await h.signup("あおい");
    const host = await h.connectHost(a, { ui: false, scopes: ["context:read"] });
    const send = (body: unknown) =>
      h.app.request(`${PUBLIC_URL}/mcp`, {
        method: "POST",
        headers: { authorization: `Bearer ${host.accessToken}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify(body),
      });
    const mixed = await send([
      { jsonrpc: "2.0", id: 1, method: "ping" },
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "souieba_policy_set", arguments: {} } },
    ]);
    expect(mixed.status).toBe(200);
    const body = (await mixed.json()) as any[];
    expect(body[0]).toMatchObject({ id: 1, result: {} });
    expect(body[1]).toMatchObject({ id: 2, error: { code: -32001, data: { code: "insufficient_scope" } } });

    const pings = Array.from({ length: 20 }, (_, i) => ({ jsonrpc: "2.0", id: i, method: "ping" }));
    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) statuses.push((await send(pings)).status);
    expect(statuses).toContain(429);
  });

  it("text/event-stream だけを受け付けるホストには、SSE の1イベントで答える", async () => {
    const h = harness();
    const a = await h.signup("あおい");
    const host = await h.connectHost(a, { ui: false });
    const res = await h.app.request(`${PUBLIC_URL}/mcp`, {
      method: "POST",
      headers: { authorization: `Bearer ${host.accessToken}`, "content-type": "application/json", accept: "text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "ping" }),
    });
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const text = await res.text();
    expect(text).toMatch(/^event: message\ndata: /);
    expect(JSON.parse(text.split("data: ")[1]!.trim()).id).toBe(7);
  });

  it("ツールの入力スキーマに、OpenAI・Gemini 系で通らない書き方（$schema・oneOf・const・巨大な上限）を出さない", async () => {
    const h = harness();
    const a = await h.signup("あおい");
    const host = await h.connectHost(a, { ui: true });
    const tools = (await host.rpc("tools/list")).body.result.tools as { name: string; inputSchema: Record<string, unknown> }[];
    const text = JSON.stringify(tools.map((t) => t.inputSchema));
    for (const bad of ['"$schema"', '"oneOf"', '"const"', "9007199254740991"]) expect(text).not.toContain(bad);
    for (const t of tools) {
      expect(t.inputSchema.type).toBe("object");
      expect(t.name).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
    }
  });

  it("Skill を Prompts と souieba_guide ツールでも読める（Skill に対応していないホスト向け）", async () => {
    const h = harness();
    const a = await h.signup("あおい");
    const host = await h.connectHost(a, { ui: false });
    const init = await host.rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "x", version: "1" } });
    expect(init.body.result.capabilities.prompts).toBeDefined();
    expect(init.body.result.instructions).toContain("souieba_guide");
    const prompts = (await host.rpc("prompts/list")).body.result.prompts.map((p: any) => p.name);
    expect(prompts).toEqual(["setup", "share", "news", "friends", "groups", "review", "feedback"]);
    const share = (await host.rpc("prompts/get", { name: "share" })).body.result;
    expect(share.messages[0].content.text).not.toMatch(/^---/);
    // 別ファイル（references/examples.md）も1つにまとめて渡す
    expect(share.messages[0].content.text).toContain("references/examples.md");
    expect((await host.rpc("prompts/get", { name: "nope" })).body.error.code).toBe(-32602);

    const list = await host.tool("souieba_guide");
    expect(list.data.topics.map((t: any) => t.topic)).toContain("friends");
    const friends = await host.tool("souieba_guide", { topic: "friends" });
    expect(friends.text).toContain("souieba_friend_request");
  });
});
