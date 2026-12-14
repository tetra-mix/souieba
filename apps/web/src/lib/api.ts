/** 同一オリジンの API（apps/server の /api/*）。Cookie のセッションで認証し、状態を変える要求は JSON で送る */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export async function api<T = unknown>(method: "GET" | "POST" | "PATCH" | "DELETE", path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      credentials: "same-origin",
      headers: body !== undefined ? { "content-type": "application/json" } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, "network", "通信できませんでした。接続を確かめてからやり直してください");
  }
  const json = (await res.json().catch(() => null)) as { ok?: boolean; data?: T; error?: { code: string; message: string } } | null;
  if (!res.ok || !json?.ok) {
    throw new ApiError(res.status, json?.error?.code ?? "error", json?.error?.message ?? "エラーが起きました。しばらくしてからやり直してください");
  }
  return json.data as T;
}

export type Me = {
  personId: string;
  displayName: string;
  /** ユーザー名（@ を除いたもの）。フレンド申請の宛先に使う */
  handle: string | null;
  /** ユーザー名で検索したときに見つかるか */
  discoverable: boolean;
  /** フレンド申請を受ける相手 */
  friendRequests: "everyone" | "groups" | "nobody";
  /** 「改善に協力する」と、残っている改善のための記録の数 */
  improvement: { optIn: boolean; records: number; retentionDays: number };
  /** 管理画面（/admin）を使えるか */
  isAdmin: boolean;
  passkeys: { id: string; name: string; createdAt: string; lastUsedAt: string | null; backedUp: boolean }[];
  agentConnections: { connectionId: string; clientName: string; scopes: string[]; createdAt: string; lastUsedAt: string | null }[];
  recentLogin: boolean;
  mcpUrl: string;
};

/** ログインしていなければ null */
export async function getMe(): Promise<Me | null> {
  try {
    return await api<Me>("GET", "/api/me");
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) return null;
    throw e;
  }
}

/** ログイン・登録のあとに戻る先。同じオリジンのパスだけを受け付ける（オープンリダイレクトを防ぐ） */
const NEXT_KEY = "souieba:next";
export function rememberNext(path: string) {
  if (path.startsWith("/") && !path.startsWith("//") && !path.startsWith("/\\")) sessionStorage.setItem(NEXT_KEY, path);
}
export function takeNext(fallback = "/account"): string {
  const v = sessionStorage.getItem(NEXT_KEY);
  sessionStorage.removeItem(NEXT_KEY);
  return v && v.startsWith("/") && !v.startsWith("//") && !v.startsWith("/\\") ? v : fallback;
}

const INVITE_KEY = "souieba:invite";
export const pendingInvite = {
  get: () => sessionStorage.getItem(INVITE_KEY) ?? undefined,
  set: (code: string) => sessionStorage.setItem(INVITE_KEY, code),
  clear: () => sessionStorage.removeItem(INVITE_KEY),
};
