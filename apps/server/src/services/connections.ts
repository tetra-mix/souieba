/**
 * Person 間の接続（FR-03）。pending → accepted / rejected、どちらからでも blocked・revoked にできる。
 * 接続しても自動共有は始まらない（共有先に選ぶまで何も届かない）。
 */
import { and, eq, or } from "drizzle-orm";
import { connections } from "../db/schema.ts";
import { newId } from "../lib/crypto.ts";
import { badRequest, conflict, forbidden, notFound } from "../errors.ts";
import { audit } from "./audit.ts";
import type { Ctx } from "./context.ts";
import { sharesActiveGroup } from "./groups.ts";
import { displayNames, requirePerson } from "./persons.ts";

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
  return rows
    .filter((r) => names.has(other(r)))
    .map((r) => ({
      connectionId: r.id,
      personId: other(r),
      displayName: names.get(other(r))!,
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
 * 同じグループにいる相手に接続を申し込む。範囲外の相手とは招待リンクでつながる（宛先検索を自分の連絡先とグループに限るため）
 */
export function requestConnection(ctx: Ctx, me: string, other: string) {
  if (me === other) throw badRequest("invalid_target", "自分には申し込めません");
  requirePerson(ctx, other);
  const existing = getConnection(ctx, me, other);
  if (existing?.status === "accepted") return { status: "accepted" as const, connectionId: existing.id };
  if (existing?.status === "blocked") throw forbidden("この相手には申し込めません");
  if (existing?.status === "pending" && existing.requesterId === me) return { status: "pending" as const, connectionId: existing.id };
  if (!sharesActiveGroup(ctx, me, other)) {
    throw forbidden("同じグループにいない相手には申し込めません。招待リンクを作って渡してください");
  }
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

/** 承認・拒否・ブロック・解除。承認（範囲を広げる操作）は呼び出し側で確認を済ませてから呼ぶ */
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
