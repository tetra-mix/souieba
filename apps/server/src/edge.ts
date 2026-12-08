/**
 * Workers の入口で、Durable Object に渡す前に弾く検査。
 * Durable Object へのリクエストは課金・無料枠に数えられるので、明らかに通らない要求はここで返す。
 * トークンの検証・CSRF の検査の本体は Durable Object の中（app.ts）で行う。
 */
import { getPath } from "hono/utils/url";

/** Durable Object（app.ts）で捌く経路。それ以外は Static Assets（Web 画面）に回す */
export function isDynamicPath(path: string): boolean {
  return (
    path === "/healthz" ||
    path === "/mcp" ||
    // 末尾に / を付けて登録されても、画面の HTML を返さない
    path === "/mcp/" ||
    path.startsWith("/api/") ||
    path.startsWith("/.well-known/oauth-") ||
    path === "/.well-known/openid-configuration" ||
    path === "/oauth/register" ||
    path === "/oauth/token" ||
    path === "/oauth/revoke"
  );
}

/** 本文の上限（Durable Object の中でも読みながら数える） */
const MAX_BODY = 64 * 1024;

const json = (status: number, code: string, message: string, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ ok: false, error: { code, message } }), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...headers },
  });

/** 通してよければ null、弾くならそのレスポンスを返す */
export function edgeGuard(req: Request, publicUrl: string): Response | null {
  const path = getPath(req);
  if (!clientIp(req)) return json(400, "bad_request", "送信元が分かりません");
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY) return json(413, "payload_too_large", "リクエストが大きすぎます");
  // トークンのない MCP 要求は、Durable Object を起こさずに 401（OAuth の発見に要る WWW-Authenticate を付ける）
  if ((path === "/mcp" || path === "/mcp/") && req.method === "POST" && !/^Bearer\s+\S+\s*$/i.test(req.headers.get("authorization") ?? "")) {
    return json(401, "unauthorized", "認証が必要です", {
      "www-authenticate": `Bearer resource_metadata="${publicUrl}/.well-known/oauth-protected-resource/mcp"`,
      // ブラウザの中で動く MCP クライアントが WWW-Authenticate を読めるように（app.ts の CORS と同じ）
      "access-control-allow-origin": "*",
      "access-control-expose-headers": "Mcp-Session-Id, WWW-Authenticate, X-Request-Id",
    });
  }
  return null;
}

/** 送信元 IP。Cloudflare が付ける CF-Connecting-IP はクライアントが偽れない */
export function clientIp(req: Request): string {
  return req.headers.get("cf-connecting-ip") ?? "";
}

/** 総当たりの対象になる経路（メール確認・Passkey・招待・OAuth）。入口で別に厳しく数える */
export function isAuthPath(req: Request): boolean {
  const path = getPath(req);
  return req.method === "POST" && (path.startsWith("/api/passkey/") || path.startsWith("/api/invites/") || path.startsWith("/oauth/"));
}
