/**
 * Person 間の接続＝フレンド（FR-03）。Discord のフレンドと同じく、ユーザー名で申請し、相手が承認するとつながる。
 * pending → accepted / rejected、どちらからでも blocked・revoked にできる。お互いに申請したら、その時点でつながる。
 * 申請を受けるかは、受ける側の設定（全員・同じグループのメンバーだけ・受けない）で決まる。
 * つながっても自動共有は始まらない（共有先に選ぶまで何も届かない）。
 */
import { and, eq, gt, or, sql } from "drizzle-orm";
import { auditEvents, connections } from "../db/schema.ts";
import { newId } from "../lib/crypto.ts";
import { badRequest, conflict, forbidden, notFound } from "../errors.ts";
import { audit } from "./audit.ts";
import type { Ctx } from "./context.ts";
import { sharesActiveGroup } from "./groups.ts";
import { DAY_MS } from "../lib/time.ts";
import { displayNames, handles, requirePerson } from "./persons.ts";

/** 1日に送れるフレンド申請の数（知らない人への一斉送信を防ぐ） */
const MAX_REQUESTS_PER_DAY = 30;

export type ConnectionStatus = "pending" | "accepted" | "rejected" | "blocked" | "revoked";

const pair = (x: string, y: string) => (x < y ? ([x, y] as const) : ([y, x] as const));

export function getConnection(ctx: Ctx, x: string, y: string) {
  const [a, b] = pair(x, y);
  return ctx.db
    .select()
    .from(connections)
    .where(and(eq(connections.personA, a), eq(connections.personB, b)))
    .get();
}

export function isConnected(ctx: Ctx, x: string, y: string): boolean {
  return getConnection(ctx, x, y)?.status === "accepted";
}

export function isBlocked(ctx: Ctx, x: string, y: string): boolean {
  return getConnection(ctx, x, y)?.status === "blocked";
}

/** 自分が関わる接続の一覧（相手の表示名つき） */
export function listConnections(ctx: Ctx, me: string) {
  const rows = ctx.db
    .select()
    .from(connections)
    .where(or(eq(connections.personA, me), eq(connections.personB, me)))
    .all()
    .filter((r) => r.status !== "rejected" && r.status !== "revoked")
    // 自分がブロックした相手は見せるが、相手にブロックされたことは見せない
    .filter((r) => r.status !== "blocked" || r.blockedBy === me);
  const other = (r: (typeof rows)[number]) => (r.personA === me ? r.personB : r.personA);
  const names = displayNames(ctx, rows.map(other));
  const hs = handles(ctx, rows.map(other));
  return rows
    .filter((r) => names.has(other(r)))
    .map((r) => ({
      connectionId: r.id,
      personId: other(r),
      displayName: names.get(other(r))!,
      handle: hs.get(other(r)) ?? null,
      status: r.status as ConnectionStatus,
      direction: r.status === "pending" ? (r.requesterId === me ? "outgoing" : "incoming") : null,
      updatedAt: r.updatedAt,
    }));
}

function upsert(ctx: Ctx, me: string, other: string, status: ConnectionStatus, opts: { requester?: string; blockedBy?: string | null } = {}) {
  const [a, b] = pair(me, other);
  const now = ctx.now.toISOString();
  const existing = getConnection(ctx, me, other);
  if (existing) {
    ctx.db
      .update(connections)
      .set({ status, requesterId: opts.requester ?? existing.requesterId, blockedBy: opts.blockedBy ?? null, updatedAt: now })
      .where(eq(connections.id, existing.id))
      .run();
    return existing.id;
  }
  const id = newId("con");
  ctx.db
    .insert(connections)
    .values({ id, personA: a, personB: b, requesterId: opts.requester ?? me, status, blockedBy: opts.blockedBy ?? null, createdAt: now, updatedAt: now })
    .run();
  return id;
}

/**
 * フレンド申請を送る。相手がすでにこちらへ申請していれば、その場でつながる（Discord と同じ）。
 * 相手が受けない設定・ブロック中なら断る（どちらの理由かは言わない）
 */
export function requestConnection(ctx: Ctx, me: string, other: string) {
  if (me === other) throw badRequest("invalid_target", "自分には申請できません");
  const target = requirePerson(ctx, other);
  const existing = getConnection(ctx, me, other);
  if (existing?.status === "accepted") return { status: "accepted" as const, connectionId: existing.id };
  const refused = () => forbidden("この相手には申請できません");
  if (existing?.status === "blocked") throw refused();
  if (existing?.status === "pending" && existing.requesterId === me) return { status: "pending" as const, connectionId: existing.id };
  if (existing?.status === "pending") {
    // 相手からの申請が届いている。こちらからも申請したので、承認したことにする
    upsert(ctx, me, other, "accepted");
    audit(ctx, { actorId: me, action: "connection.accept", target: existing.id, reason: "mutual_request" });
    return { status: "accepted" as const, connectionId: existing.id };
  }
  if (target.friendRequests === "nobody" || (target.friendRequests === "groups" && !sharesActiveGroup(ctx, me, other))) throw refused();
  const since = new Date(ctx.now.getTime() - DAY_MS).toISOString();
  const sent =
    ctx.db
      .select({ n: sql<number>`count(*)` })
      .from(auditEvents)
      .where(and(eq(auditEvents.actorId, me), eq(auditEvents.action, "connection.request"), gt(auditEvents.createdAt, since)))
      .get()?.n ?? 0;
  if (sent >= MAX_REQUESTS_PER_DAY) throw badRequest("limit_reached", "今日送れるフレンド申請の数の上限です。明日またお試しください");
  const id = upsert(ctx, me, other, "pending", { requester: me });
  audit(ctx, { actorId: me, action: "connection.request", target: id });
  return { status: "pending" as const, connectionId: id };
}

/** 招待リンクを受け入れたとき（受け入れた本人が承認したことになる） */
export function connectByInvite(ctx: Ctx, inviter: string, invitee: string) {
  if (inviter === invitee) throw badRequest("invalid_invite", "自分の招待は受け入れられません");
  const existing = getConnection(ctx, inviter, invitee);
  if (existing?.status === "blocked") throw forbidden("この招待は使えません");
  if (existing?.status === "accepted") return existing.id;
  const id = upsert(ctx, inviter, invitee, "accepted", { requester: inviter });
  audit(ctx, { actorId: invitee, action: "connection.accept_invite", target: id });
  return id;
}

export type Response = "accept" | "reject" | "block" | "unblock" | "remove";

/** 承認・拒否・ブロック・ブロック解除・フレンド解除。どれもすぐ適用する */
export function respondConnection(ctx: Ctx, me: string, other: string, response: Response) {
  const existing = getConnection(ctx, me, other);
  if (response === "block") {
    requirePerson(ctx, other);
    // 相手がすでにブロックしているときは何も変えない（ブロックし返して解除し、相手のブロックを外せないように）
    if (existing?.status === "blocked") {
      if (existing.blockedBy !== me) audit(ctx, { actorId: me, action: "connection.block", target: existing.id, reason: "already_blocked_by_other" });
      return { status: "blocked" as const };
    }
    const id = upsert(ctx, me, other, "blocked", { blockedBy: me });
    audit(ctx, { actorId: me, action: "connection.block", target: id });
    return { status: "blocked" as const };
  }
  if (!existing) throw notFound("接続");
  if (response === "unblock") {
    if (existing.status !== "blocked" || existing.blockedBy !== me) throw conflict("not_blocked", "ブロックしていません");
    upsert(ctx, me, other, "revoked");
    audit(ctx, { actorId: me, action: "connection.unblock", target: existing.id });
    return { status: "revoked" as const };
  }
  if (existing.status === "blocked") throw forbidden("この接続は変更できません");
  if (response === "remove") {
    upsert(ctx, me, other, "revoked");
    audit(ctx, { actorId: me, action: "connection.remove", target: existing.id });
    return { status: "revoked" as const };
  }
  if (existing.status !== "pending" || existing.requesterId === me) throw conflict("not_pending", "承認待ちの申し込みがありません");
  const status = response === "accept" ? "accepted" : "rejected";
  upsert(ctx, me, other, status);
  audit(ctx, { actorId: me, action: `connection.${response}`, target: existing.id });
  return { status };
}
