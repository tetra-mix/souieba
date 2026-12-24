/**
 * 招待。友だち（接続）とグループの2種類。
 * リンクで渡す招待は、コードのハッシュだけを持ち、URL のフラグメント（#）に入れて渡す（サーバのアクセスログや Referer に残さない）。
 * グループには、フレンドを直接招待することもできる（Discord の「フレンドをサーバーに招待」）。相手の「届いた招待」に出て、本人が参加を押す。
 * まだ登録していない人には、リンクで渡す。
 */
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { accounts, invites } from "../db/schema.ts";
import { newId, newSecret, sha256 } from "../lib/crypto.ts";
import { DAY_MS, isoAfter } from "../lib/time.ts";
import { badRequest, forbidden, gone, notFound } from "../errors.ts";
import { audit } from "./audit.ts";
import { connectByInvite, isBlocked, isConnected } from "./connections.ts";
import type { Ctx } from "./context.ts";
import { activeGroup, joinGroup, membership } from "./groups.ts";

const isAdminRole = (role: string | undefined) => role === "owner" || role === "admin";
import { getPerson } from "./persons.ts";

const INVITE_TTL_MS = 7 * DAY_MS;
const MAX_OPEN_INVITES = 30;

export function inviteUrl(ctx: Ctx, code: string): string {
  return `${ctx.config.publicUrl}/invite#${code}`;
}

function countOpen(ctx: Ctx, me: string): number {
  return (
    ctx.db
      .select({ n: sql<number>`count(*)` })
      .from(invites)
      .where(and(eq(invites.inviterId, me), isNull(invites.revokedAt), sql`${invites.expiresAt} > ${ctx.now.toISOString()}`, sql`${invites.uses} < ${invites.maxUses}`))
      .get()?.n ?? 0
  );
}

type InviteOptions = { kind: "connection" } | { kind: "group"; groupId: string; maxUses: number; inviteeId?: string };
export type InviteSecret = { code: string; codeHash: string };

/** 招待コードとそのハッシュ。ハッシュの計算は非同期なので、招待を入れるトランザクションの前に作っておく */
export async function newInviteSecret(): Promise<InviteSecret> {
  const code = newSecret("inv", 24);
  return { code, codeHash: await sha256(code) };
}

export async function createInvite(ctx: Ctx, me: string, opts: InviteOptions) {
  return insertInvite(ctx, me, opts, await newInviteSecret());
}

/** 招待を作る（同期。ほかの書き込みと同じトランザクションに入れられる） */
export function insertInvite(ctx: Ctx, me: string, opts: InviteOptions, { code, codeHash }: InviteSecret) {
  if (countOpen(ctx, me) >= MAX_OPEN_INVITES) throw badRequest("limit_reached", "有効な招待が多すぎます。使わない招待を取り消してください");
  let groupId: string | null = null;
  let maxUses = 1;
  let inviteeId: string | null = null;
  if (opts.kind === "group") {
    // 新しいメンバーは、グループ宛てに共有している全員の宛先に入る。だれを入れるかはオーナーと管理者が決める
    const m = membership(ctx, opts.groupId, me);
    if (!m) throw notFound("グループ");
    if (!isAdminRole(m.role)) throw forbidden("グループに招待できるのはオーナーと管理者だけです");
    groupId = opts.groupId;
    maxUses = Math.min(Math.max(Math.trunc(opts.maxUses), 1), 100);
    if (opts.inviteeId) {
      // フレンドへの直接の招待。つながっている相手だけ
      if (!isConnected(ctx, me, opts.inviteeId) || isBlocked(ctx, me, opts.inviteeId)) throw forbidden("フレンドだけを直接招待できます");
      if (membership(ctx, opts.groupId, opts.inviteeId)) throw badRequest("already_member", "すでにグループのメンバーです");
      inviteeId = opts.inviteeId;
      maxUses = 1;
    }
  }
  const id = newId("ivt");
  const expiresAt = isoAfter(ctx.now, INVITE_TTL_MS);
  ctx.db
    .insert(invites)
    .values({
      id,
      codeHash,
      inviterId: me,
      kind: opts.kind,
      groupId,
      inviteeId,
      maxUses,
      createdAt: ctx.now.toISOString(),
      expiresAt,
    })
    .run();
  audit(ctx, { actorId: me, action: `invite.create`, target: id, reason: inviteeId ? "group_direct" : opts.kind });
  // 直接の招待は、相手の「届いた招待」に出るのでリンクは返さない
  return inviteeId ? { inviteId: id, expiresAt, maxUses, inviteeId } : { inviteId: id, url: inviteUrl(ctx, code), expiresAt, maxUses };
}

/** 招待を1回分使う。取り消し・期限切れ・上限は、同じ文の中で確かめる（同時に使われても上限を超えない） */
export function consumeInvite(ctx: Ctx, inviteId: string): boolean {
  return (
    ctx.db
      .update(invites)
      .set({ uses: sql`${invites.uses} + 1` })
      .where(and(eq(invites.id, inviteId), isNull(invites.revokedAt), gt(invites.expiresAt, ctx.now.toISOString()), sql`${invites.uses} < ${invites.maxUses}`))
      .returning({ id: invites.id })
      .all().length > 0
  );
}

async function findUsable(ctx: Ctx, code: string, opts: { signupBy?: string } = {}) {
  if (!/^inv_[A-Za-z0-9_-]{20,64}$/.test(code)) throw notFound("招待");
  const row = ctx.db
    .select()
    .from(invites)
    .where(eq(invites.codeHash, await sha256(code)))
    .get();
  if (!row) throw notFound("招待");
  // 登録に使った本人は、その招待を（上限に達していても）一度だけ受け入れられる
  const usedUp = row.uses >= row.maxUses && !(opts.signupBy && signupInviteOf(ctx, opts.signupBy) === row.id);
  if (row.revokedAt || row.expiresAt <= ctx.now.toISOString() || usedUp) throw gone("invite_expired", "この招待は使えなくなりました。招待した人に新しいリンクを頼んでください");
  const inviter = getPerson(ctx, row.inviterId);
  if (!inviter) throw gone("invite_expired", "この招待は使えなくなりました");
  return { row, inviter };
}

/** 招待を開いたときに見せる内容（ログイン前でも見られる。招待者・グループ名・参加するプロジェクト） */
export async function previewInvite(ctx: Ctx, code: string, viewer?: string) {
  const { row, inviter } = await findUsable(ctx, code, { signupBy: viewer });
  const group = row.groupId ? activeGroup(ctx, row.groupId) : undefined;
  if (row.kind === "group" && !group) throw gone("invite_expired", "このグループはなくなりました");
  return {
    kind: row.kind,
    inviter: { personId: inviter.id, displayName: inviter.displayName },
    group: group ? { groupId: group.id, name: group.name } : null,
    expiresAt: row.expiresAt,
  };
}

/** 招待を受け入れる（ログイン済みの本人が、内容を確かめて押したときだけ） */
export async function acceptInvite(ctx: Ctx, me: string, code: string) {
  const { row } = await findUsable(ctx, code, { signupBy: me });
  if (row.inviterId === me) throw badRequest("own_invite", "自分の招待は受け入れられません");
  if (row.inviteeId && row.inviteeId !== me) throw notFound("招待");
  return acceptInviteRow(ctx, me, row);
}

/** 登録に使った招待のうち、まだ受け入れていないもの。使えなくなっていれば undefined */
export function pendingSignupInvite(ctx: Ctx, me: string) {
  const id = signupInviteOf(ctx, me);
  const row = id ? ctx.db.select().from(invites).where(eq(invites.id, id)).get() : undefined;
  if (!row || row.revokedAt || row.expiresAt <= ctx.now.toISOString() || row.inviterId === me || !getPerson(ctx, row.inviterId)) return undefined;
  if (row.kind === "connection") return isConnected(ctx, me, row.inviterId) || isBlocked(ctx, me, row.inviterId) ? undefined : row;
  if (!row.groupId || !activeGroup(ctx, row.groupId) || membership(ctx, row.groupId, me)) return undefined;
  return isAdminRole(membership(ctx, row.groupId, row.inviterId)?.role) ? row : undefined;
}

export function acceptInviteRow(ctx: Ctx, me: string, row: typeof invites.$inferSelect) {
  return ctx.db.transaction(() => {
    const person = getPerson(ctx, me)!;
    if (signupInviteOf(ctx, me) === row.id) {
      // 登録で1回分を使った招待。数え直さず、取り消し・期限だけを確かめ、印を消す（2回目は通常どおり数える）
      const still = ctx.db
        .select({ id: invites.id })
        .from(invites)
        .where(and(eq(invites.id, row.id), isNull(invites.revokedAt), gt(invites.expiresAt, ctx.now.toISOString())))
        .get();
      if (!still) throw gone("invite_expired", "この招待は使えなくなりました");
      ctx.db.update(accounts).set({ signupInviteId: null }).where(eq(accounts.id, person.accountId)).run();
    } else if (!consumeInvite(ctx, row.id)) {
      throw gone("invite_expired", "この招待は使えなくなりました");
    }
    if (row.kind === "connection") {
      connectByInvite(ctx, row.inviterId, me);
      return { kind: "connection" as const, personId: row.inviterId };
    }
    if (!row.groupId || !isAdminRole(membership(ctx, row.groupId, row.inviterId)?.role)) throw forbidden("この招待は使えなくなりました");
    joinGroup(ctx, me, row.groupId, { invitedAt: row.inviteeId === me ? row.createdAt : undefined });
    audit(ctx, { actorId: me, action: "invite.accept", target: row.id });
    return { kind: "group" as const, groupId: row.groupId };
  });
}

function signupInviteOf(ctx: Ctx, personId: string): string | null {
  const p = getPerson(ctx, personId);
  if (!p) return null;
  return ctx.db.select({ v: accounts.signupInviteId }).from(accounts).where(eq(accounts.id, p.accountId)).get()?.v ?? null;
}

export function revokeInvite(ctx: Ctx, me: string, inviteId: string) {
  const row = ctx.db
    .select()
    .from(invites)
    .where(and(eq(invites.id, inviteId), eq(invites.inviterId, me)))
    .get();
  if (!row) throw notFound("招待");
  ctx.db.update(invites).set({ revokedAt: ctx.now.toISOString() }).where(eq(invites.id, inviteId)).run();
  audit(ctx, { actorId: me, action: "invite.revoke", target: inviteId });
}

/** 自分に届いた、グループへの直接の招待（Discord の DM に届くサーバー招待にあたる） */
export function incomingGroupInvites(ctx: Ctx, me: string) {
  const now = ctx.now.toISOString();
  return ctx.db
    .select()
    .from(invites)
    .where(and(eq(invites.inviteeId, me), isNull(invites.revokedAt)))
    .all()
    .filter((r) => r.expiresAt > now && r.uses < r.maxUses && r.groupId && activeGroup(ctx, r.groupId) && !membership(ctx, r.groupId, me))
    .map((r) => ({
      inviteId: r.id,
      group: { groupId: r.groupId!, name: activeGroup(ctx, r.groupId!)!.name },
      inviter: { personId: r.inviterId, displayName: getPerson(ctx, r.inviterId)?.displayName ?? "（不明）" },
      expiresAt: r.expiresAt,
    }));
}

/** 届いた直接の招待に参加する・断る */
export function respondGroupInvite(ctx: Ctx, me: string, inviteId: string, accept: boolean) {
  const row = ctx.db
    .select()
    .from(invites)
    .where(and(eq(invites.id, inviteId), eq(invites.inviteeId, me)))
    .get();
  if (!row || !row.groupId) throw notFound("招待");
  if (!accept) {
    ctx.db.update(invites).set({ revokedAt: ctx.now.toISOString() }).where(eq(invites.id, inviteId)).run();
    audit(ctx, { actorId: me, action: "invite.decline", target: inviteId });
    return { kind: "group" as const, groupId: row.groupId, joined: false };
  }
  return ctx.db.transaction(() => {
    if (!isAdminRole(membership(ctx, row.groupId!, row.inviterId)?.role) || !consumeInvite(ctx, row.id)) throw gone("invite_expired", "この招待は使えなくなりました");
    joinGroup(ctx, me, row.groupId!, { invitedAt: row.createdAt });
    audit(ctx, { actorId: me, action: "invite.accept", target: row.id });
    return { kind: "group" as const, groupId: row.groupId!, joined: true };
  });
}

export function listInvites(ctx: Ctx, me: string) {
  const now = ctx.now.toISOString();
  return ctx.db
    .select()
    .from(invites)
    .where(and(eq(invites.inviterId, me), isNull(invites.revokedAt)))
    .all()
    .filter((r) => r.expiresAt > now && r.uses < r.maxUses)
    .map((r) => ({ inviteId: r.id, kind: r.kind, groupId: r.groupId, inviteeId: r.inviteeId, uses: r.uses, maxUses: r.maxUses, expiresAt: r.expiresAt }));
}

/** 招待コードが今使えるなら、その招待の ID（招待制の登録で、登録を始める前に確かめる） */
export async function usableInviteId(ctx: Ctx, code: string): Promise<string> {
  return (await findUsable(ctx, code)).row.id;
}

export function isInviteUsable(ctx: Ctx, inviteId: string): boolean {
  const row = ctx.db.select().from(invites).where(eq(invites.id, inviteId)).get();
  return !!row && !row.revokedAt && row.expiresAt > ctx.now.toISOString() && row.uses < row.maxUses && !!getPerson(ctx, row.inviterId);
}
