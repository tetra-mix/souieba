/**
 * MCP Events（Webhook Push）。OpenAI の MCP Events（events/list・subscribe・unsubscribe、Standard Webhooks の署名）に合わせる。
 * Push は「新着がある」ことを知らせるだけで、本文は OAuth 済みの Pull（souieba_context_get）で取る。
 * payload は event_id と短命のハンドルなど最小限にし、本文・表示名・Project 名を入れない。
 * 配送は at-least-once。失敗は指数バックオフで最大5回まで再試行し、それでも届かなければ Pull で回収する。
 */
import { and, asc, eq, gt, lte } from "drizzle-orm";
import { agentConnections, eventOutbox, subscriptions } from "../db/schema.ts";
import { SecretBox, b64, fromB64, hmacSha256, newId, randomBytes, sha256, timingSafeEqual } from "../lib/crypto.ts";
import { DAY_MS, HOUR_MS, MINUTE_MS, isoAfter } from "../lib/time.ts";
import { badRequest } from "../errors.ts";
import { isPublicHostname } from "../net.ts";
import { audit } from "./audit.ts";
import { type Ctx, type Principal, requireConnectionId } from "./context.ts";

export const CONTEXT_AVAILABLE = "friend.context.available";

const DEFAULT_TTL_MS = 7 * DAY_MS;
const MAX_TTL_MS = 30 * DAY_MS;
const MIN_TTL_MS = HOUR_MS;
const MAX_SUBSCRIPTIONS_PER_PERSON = 10;
/** 再試行の間隔（初回のあと最大5回） */
const BACKOFF_MS = [30_000, 2 * MINUTE_MS, 10 * MINUTE_MS, HOUR_MS, 6 * HOUR_MS];
const SEND_TIMEOUT_MS = 10_000;
const MAX_BODY = 256 * 1024;

export const EVENT_DEFINITIONS = [
  {
    name: CONTEXT_AVAILABLE,
    description:
      "友人から新しい近況が届いたときの通知。本文は含まないので、souieba_context_get で先頭の1件を取得する。重複して届くことがあるので eventId で重複を除く。",
    delivery: ["webhook"],
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    payloadSchema: {
      type: "object",
      properties: {
        eventId: { type: "string" },
        timestamp: { type: "string", format: "date-time" },
        recipientPersonId: { type: "string" },
        contextHandle: { type: "string" },
        revision: { type: "integer" },
        expiresAt: { type: "string", format: "date-time" },
      },
      required: ["eventId", "timestamp", "recipientPersonId", "contextHandle", "revision", "expiresAt"],
      additionalProperties: false,
    },
  },
] as const;

/** JSON-RPC のエラー（-32015 CallbackEndpointError）として返すもの */
export class CallbackEndpointError extends Error {
  constructor(readonly reason: string) {
    super(`コールバック先を確認できませんでした（${reason}）`);
  }
}

export type SubscribeParams = {
  name: string;
  arguments?: Record<string, unknown>;
  delivery: { mode: "webhook"; url: string; secret: string };
  cursor?: string | null;
  ttlMs?: number | null;
};

export type Fetcher = (req: Request) => Promise<Response>;

/** Standard Webhooks の署名（v1,<base64 HMAC-SHA256(id.timestamp.body)>） */
export async function signWebhook(secret: string, id: string, timestamp: number, body: string): Promise<string> {
  const key = fromB64(secret.slice("whsec_".length));
  return `v1,${b64(await hmacSha256(key, `${id}.${timestamp}.${body}`))}`;
}

function validSecret(secret: string): boolean {
  if (!/^whsec_[A-Za-z0-9+/]+={0,2}$/.test(secret)) return false;
  try {
    const n = fromB64(secret.slice(6)).length;
    return n >= 24 && n <= 64;
  } catch {
    return false;
  }
}

/** コールバック先。https・公開のホスト名だけ（社内・ループバック・IP 直書きの非公開アドレスへは送らない） */
export function validCallbackUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw badRequest("invalid_callback", "コールバック URL が不正です");
  }
  if (url.protocol !== "https:" || url.username || url.password || url.hash) throw badRequest("invalid_callback", "コールバック URL は https にしてください");
  if (url.port && url.port !== "443") throw badRequest("invalid_callback", "コールバック URL のポートは 443 にしてください");
  if (!isPublicHostname(url.hostname)) throw badRequest("invalid_callback", "コールバック URL は公開されたホストにしてください");
  return url;
}

function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson((v as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v);
}

async function post(fetcher: Fetcher, url: string, secret: string, subscriptionId: string, id: string, body: string, now: Date) {
  const ts = Math.floor(now.getTime() / 1000);
  const req = new Request(url, {
    method: "POST",
    redirect: "manual",
    headers: {
      "content-type": "application/json",
      "webhook-id": id,
      "webhook-timestamp": String(ts),
      "webhook-signature": await signWebhook(secret, id, ts, body),
      "x-mcp-subscription-id": subscriptionId,
      "user-agent": "Souieba-Webhook/3",
    },
    body,
  });
  return fetcher(req);
}

async function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([p, new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error("timeout")), ms)))]);
  } finally {
    clearTimeout(timer);
  }
}

/** 到達性の確認。一度だけ使う challenge を送り、同じ値を返すか確かめる */
async function verifyCallback(fetcher: Fetcher, url: string, secret: string, subscriptionId: string, now: Date) {
  const challenge = b64(randomBytes(24));
  const body = JSON.stringify({ type: "verification", challenge });
  let res: Response;
  try {
    res = await withTimeout(post(fetcher, url, secret, subscriptionId, newId("evt"), body, now), SEND_TIMEOUT_MS);
  } catch (e) {
    throw new CallbackEndpointError(e instanceof Error && e.message === "timeout" ? "timeout" : "unreachable");
  }
  if (res.status < 200 || res.status >= 300) throw new CallbackEndpointError("challenge_failed");
  const text = await withTimeout(res.text(), SEND_TIMEOUT_MS).catch(() => "");
  let echoed: unknown;
  try {
    echoed = (JSON.parse(text.slice(0, 4096)) as { challenge?: unknown }).challenge;
  } catch {
    throw new CallbackEndpointError("challenge_failed");
  }
  if (typeof echoed !== "string" || !(await timingSafeEqual(echoed, challenge))) throw new CallbackEndpointError("challenge_failed");
}

/** 主体・URL・イベント名・引数から決まる購読 ID */
async function subscriptionId(personId: string, connectionId: string, url: string, name: string, args: Record<string, unknown> | undefined) {
  return `sub_${(await sha256(`${personId}|${connectionId}|${url}|${name}|${canonicalJson(args ?? {})}`)).slice(0, 32)}`;
}

/** 上限の確認。すでに有効な同じ購読の更新は数えない */
function checkSubscriptionLimit(ctx: Ctx, personId: string, id: string) {
  const active = ctx.db
    .select({ id: subscriptions.id })
    .from(subscriptions)
    .where(and(eq(subscriptions.personId, personId), eq(subscriptions.status, "active"), gt(subscriptions.expiresAt, ctx.now.toISOString())))
    .all();
  if (!active.some((r) => r.id === id) && active.length >= MAX_SUBSCRIPTIONS_PER_PERSON) throw badRequest("limit_reached", "購読の数の上限です");
}

export async function subscribe(ctx: Ctx, p: Principal, params: SubscribeParams, fetcher: Fetcher, box: SecretBox) {
  const connectionId = requireConnectionId(p);
  if (params.name !== CONTEXT_AVAILABLE) throw badRequest("unknown_event", "不明なイベントです");
  if (params.arguments && Object.keys(params.arguments).length > 0) throw badRequest("invalid_arguments", "このイベントは引数を取りません");
  if (params.delivery?.mode !== "webhook") throw badRequest("unsupported_delivery", "webhook だけに対応しています");
  const url = validCallbackUrl(params.delivery.url).toString();
  if (!validSecret(params.delivery.secret)) throw badRequest("invalid_secret", "secret は whsec_ で始まる 24〜64 バイトの base64 にしてください");
  const requested = params.ttlMs === undefined ? DEFAULT_TTL_MS : params.ttlMs === null ? MAX_TTL_MS : params.ttlMs;
  if (typeof requested !== "number" || !Number.isFinite(requested) || requested <= 0) throw badRequest("invalid_ttl", "ttlMs が不正です");
  const ttl = Math.min(Math.max(requested, MIN_TTL_MS), MAX_TTL_MS);

  // 同じ購読をもう一度呼ぶと、期限と秘密を更新する
  const id = await subscriptionId(p.personId, connectionId, url, params.name, params.arguments);
  const existing = ctx.db.select().from(subscriptions).where(eq(subscriptions.id, id)).get();
  checkSubscriptionLimit(ctx, p.personId, id);

  // 秘密が同じで、確認から1日以内の有効な購読なら、到達性の確認を省く
  const sameSecret = existing ? (await box.open(existing.secretEnc, id).catch(() => null)) === params.delivery.secret : false;
  const recentlyVerified = existing?.status === "active" && sameSecret && existing.updatedAt > new Date(ctx.now.getTime() - DAY_MS).toISOString();
  if (!recentlyVerified) await verifyCallback(fetcher, url, params.delivery.secret, id, ctx.now);

  const now = ctx.now.toISOString();
  const expiresAt = isoAfter(ctx.now, ttl);
  const secretEnc = await box.seal(params.delivery.secret, id);
  // 確認の通信を待つあいだに別の要求が入りうるので、書き込みの直前に上限を確かめ直し、挿入か更新かを1文で行う
  checkSubscriptionLimit(ctx, p.personId, id);
  const updatedAt = recentlyVerified && existing ? existing.updatedAt : now;
  ctx.db
    .insert(subscriptions)
    .values({ id, personId: p.personId, connectionId, eventName: params.name, url, secretEnc, status: "active", createdAt: now, updatedAt, expiresAt })
    .onConflictDoUpdate({ target: subscriptions.id, set: { secretEnc, status: "active", expiresAt, updatedAt } })
    .run();
  audit(ctx, { actorId: p.personId, action: "events.subscribe", target: id });
  // 本文は Pull で取り直せるので、過去のイベントは再送しない（cursor は null）
  return { id, refreshBefore: expiresAt, cursor: null, truncated: false };
}

export async function unsubscribe(ctx: Ctx, p: Principal, params: { name: string; arguments?: Record<string, unknown>; delivery: { mode: string; url: string } }) {
  const connectionId = requireConnectionId(p);
  let url: string;
  try {
    url = new URL(params.delivery?.url).toString();
  } catch {
    return {};
  }
  const id = await subscriptionId(p.personId, connectionId, url, params.name, params.arguments);
  ctx.db
    .update(subscriptions)
    .set({ status: "stopped", updatedAt: ctx.now.toISOString() })
    .where(and(eq(subscriptions.id, id), eq(subscriptions.personId, p.personId)))
    .run();
  audit(ctx, { actorId: p.personId, action: "events.unsubscribe", target: id });
  return {};
}

/** 新着の近況を、受け取る人の有効な購読に積む。送信は alarm（processOutbox）で行う */
export function enqueueContextAvailable(ctx: Ctx, recipientId: string, info: { handle: string; expiresAt: string; revision: number }) {
  const now = ctx.now.toISOString();
  const subs = ctx.db
    .select({ id: subscriptions.id })
    .from(subscriptions)
    .where(and(eq(subscriptions.personId, recipientId), eq(subscriptions.status, "active"), gt(subscriptions.expiresAt, now)))
    .all();
  for (const s of subs) {
    const eventId = newId("evt");
    const payload = {
      eventId,
      name: CONTEXT_AVAILABLE,
      timestamp: now,
      data: { eventId, timestamp: now, recipientPersonId: recipientId, contextHandle: info.handle, revision: info.revision, expiresAt: info.expiresAt },
      cursor: null,
    };
    ctx.db.insert(eventOutbox).values({ id: eventId, subscriptionId: s.id, payload: JSON.stringify(payload), status: "pending", nextAttemptAt: now, createdAt: now }).run();
  }
  if (subs.length > 0) ctx.wakeOutbox(ctx.now);
}

/** 送信待ちの Webhook を送る。次に起きるべき時刻を返す（なければ null） */
export async function processOutbox(ctx: Ctx, fetcher: Fetcher, box: SecretBox, limit = 25): Promise<Date | null> {
  const now = ctx.now.toISOString();
  // 送るたびに今の時刻を署名に入れる（まとめて送ると、後ろのほうの webhook-timestamp が古くなるため）
  const started = Date.now();
  const sendTime = () => new Date(ctx.now.getTime() + (Date.now() - started));
  const due = ctx.db
    .select()
    .from(eventOutbox)
    .where(and(eq(eventOutbox.status, "pending"), lte(eventOutbox.nextAttemptAt, now)))
    .orderBy(asc(eventOutbox.nextAttemptAt))
    .limit(limit)
    .all();
  for (const ev of due) {
    const sub = ctx.db.select().from(subscriptions).where(eq(subscriptions.id, ev.subscriptionId)).get();
    const conn = sub ? ctx.db.select().from(agentConnections).where(eq(agentConnections.id, sub.connectionId)).get() : undefined;
    if (!sub || sub.status !== "active" || sub.expiresAt <= now || !conn || conn.revokedAt) {
      ctx.db.update(eventOutbox).set({ status: "dropped" }).where(eq(eventOutbox.id, ev.id)).run();
      continue;
    }
    // 同意し直して events:manage を外した接続には、前の同意で作った購読からも送らない
    if (!conn.scope.split(" ").includes("events:manage")) {
      ctx.db.update(eventOutbox).set({ status: "dropped" }).where(eq(eventOutbox.id, ev.id)).run();
      ctx.db.update(subscriptions).set({ status: "stopped", updatedAt: now }).where(eq(subscriptions.id, sub.id)).run();
      continue;
    }
    let status = 0;
    try {
      const secret = await box.open(sub.secretEnc, sub.id);
      if (ev.payload.length > MAX_BODY) status = 413;
      else {
        const res = await withTimeout(post(fetcher, sub.url, secret, sub.id, ev.id, ev.payload, sendTime()), SEND_TIMEOUT_MS);
        status = res.status;
        await res.body?.cancel().catch(() => {});
      }
    } catch {
      status = 0;
    }
    const attempts = ev.attempts + 1;
    if (status >= 200 && status < 300) {
      ctx.db.update(eventOutbox).set({ status: "sent", attempts, lastStatus: status }).where(eq(eventOutbox.id, ev.id)).run();
    } else if (status === 410) {
      // 受け取り側が購読をやめた
      ctx.db.update(eventOutbox).set({ status: "dropped", attempts, lastStatus: status }).where(eq(eventOutbox.id, ev.id)).run();
      ctx.db.update(subscriptions).set({ status: "stopped", updatedAt: now }).where(eq(subscriptions.id, sub.id)).run();
    } else if (status === 413 || attempts > BACKOFF_MS.length) {
      ctx.db.update(eventOutbox).set({ status: status === 413 ? "dropped" : "failed", attempts, lastStatus: status }).where(eq(eventOutbox.id, ev.id)).run();
    } else {
      const delay = BACKOFF_MS[attempts - 1]!;
      ctx.db
        .update(eventOutbox)
        .set({ attempts, lastStatus: status, nextAttemptAt: isoAfter(ctx.now, delay) })
        .where(eq(eventOutbox.id, ev.id))
        .run();
    }
  }
  const next = ctx.db
    .select({ at: eventOutbox.nextAttemptAt })
    .from(eventOutbox)
    .where(eq(eventOutbox.status, "pending"))
    .orderBy(asc(eventOutbox.nextAttemptAt))
    .limit(1)
    .get();
  return next ? new Date(next.at) : null;
}

/** AI ホストとの接続を取り消したとき、その購読も止める */
export function stopSubscriptionsForConnection(ctx: Ctx, connectionId: string) {
  ctx.db
    .update(subscriptions)
    .set({ status: "stopped", updatedAt: ctx.now.toISOString() })
    .where(eq(subscriptions.connectionId, connectionId))
    .run();
}
