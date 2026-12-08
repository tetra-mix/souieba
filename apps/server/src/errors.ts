import type { ContentfulStatusCode } from "hono/utils/http-status";

/**
 * API・MCP ツールの共通のエラー。code は機械が読む値、message は利用者と AI に見せる日本語。
 * message に本文・トークン・メールアドレスを入れない
 */
export class ApiError extends Error {
  constructor(
    readonly status: ContentfulStatusCode,
    readonly code: string,
    message: string,
    readonly retryable = false,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

export const unauthorized = (msg = "認証が必要です") => new ApiError(401, "unauthorized", msg);
export const forbidden = (msg = "この操作の権限がありません") => new ApiError(403, "forbidden", msg);
export const insufficientScope = (scope: string) =>
  new ApiError(403, "insufficient_scope", `この操作には ${scope} の許可が必要です。AI ホストで Souieba を再接続し、許可を追加してください`, false, { scope });
export const notFound = (what = "対象") => new ApiError(404, "not_found", `${what}が見つかりません`);
export const badRequest = (code: string, msg: string, details?: Record<string, unknown>) => new ApiError(400, code, msg, false, details);
export const conflict = (code: string, msg: string, details?: Record<string, unknown>) => new ApiError(409, code, msg, false, details);
export const gone = (code: string, msg: string) => new ApiError(410, code, msg);
export const tooManyRequests = (msg = "リクエストが多すぎます。しばらく待ってからやり直してください") => new ApiError(429, "rate_limited", msg, true);
