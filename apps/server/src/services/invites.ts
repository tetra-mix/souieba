/**
 * 招待リンク。友だち（接続）とグループの2種類。
 * コードはハッシュだけを持ち、URL のフラグメント（#）に入れて渡す（サーバのアクセスログや Referer に残さない）。
 */
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { accounts, invites } from "../db/schema.ts";
import { newId, newSecret, sha256 } from "../lib/crypto.ts";
import { DAY_MS, isoAfter } from "../lib/time.ts";
import { badRequest, forbidden, gone, notFound } from "../errors.ts";
import { audit } from "./audit.ts";
import { connectByInvite } from "./connections.ts";
import type { Ctx } from "./context.ts";
import { activeGroup, activeGroupProject, joinGroup, membership } from "./groups.ts";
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

export async function createInvite(ctx: Ctx, me: string, opts: { kind: "connection" } | { kind: "group"; groupId: string; groupProjectIds: string[]; maxUses: number }) {
  if (countOpen(ctx, me) >= MAX_OPEN_INVITES) throw badRequest("limit_reached", "有効な招待が多すぎます。使わない招待を取り消してください");
  let groupId: string | null = null;
  let projectIds: string[] = [];
  let maxUses = 1;
  if (opts.kind === "group") {
    // 新しいメンバーは、グループ宛てに共有している全員の宛先に入る。だれを入れるかは管理者だけが決める
    const m = membership(ctx, opts.groupId, me);
    if (!m) throw notFound("グループ");
    if (m.role !== "owner") throw forbidden("グループに招待できるのは管理者だけです");
    groupId = opts.groupId;
    projectIds = [...new Set(opts.groupProjectIds)];
    for (const pid of projectIds) if (activeGroupProject(ctx, pid)?.groupId !== groupId) throw notFound("グループのプロジェクト");
    maxUses = Math.min(Math.max(Math.trunc(opts.maxUses), 1), 100);
  }
  const code = newSecret("inv", 24);
  const id = newId("ivt");
  const expiresAt = isoAfter(ctx.now, INVITE_TTL_MS);
  ctx.db
    .insert(invites)
    .values({
      id,
      codeHash: await sha256(code),
      inviterId: me,
      kind: opts.kind,
      groupId,
      groupProjectIds: JSON.stringify(projectIds),
      maxUses,
      createdAt: ctx.now.toISOString(),
      expiresAt,
    })
    .run();
  audit(ctx, { actorId: me, action: `invite.create`, target: id, reason: opts.kind });
  return { inviteId: id, url: inviteUrl(ctx, code), expiresAt, maxUses };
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
  const projects = (JSON.parse(row.groupProjectIds) as string[]).flatMap((id) => {
    const p = activeGroupProject(ctx, id);
    return p ? [{ groupProjectId: p.id, name: p.name }] : [];
  });
  return {
    kind: row.kind,
    inviter: { personId: inviter.id, displayName: inviter.displayName },
    group: group ? { groupId: group.id, name: group.name } : null,
    groupProjects: projects,
    expiresAt: row.expiresAt,
  };
}

/** 招待を受け入れる（ログイン済みの本人が、内容を確かめて押したときだけ） */
export async function acceptInvite(ctx: Ctx, me: string, code: string) {
  const { row } = await findUsable(ctx, code, { signupBy: me });
  if (row.inviterId === me) throw badRequest("own_invite", "自分の招待は受け入れられません");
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
    if (!row.groupId || membership(ctx, row.groupId, row.inviterId)?.role !== "owner") throw forbidden("この招待は使えなくなりました");
    joinGroup(ctx, me, row.groupId, JSON.parse(row.groupProjectIds) as string[]);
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

export function listInvites(ctx: Ctx, me: string) {
  const now = ctx.now.toISOString();
  return ctx.db
    .select()
    .from(invites)
    .where(and(eq(invites.inviterId, me), isNull(invites.revokedAt)))
    .all()
    .filter((r) => r.expiresAt > now && r.uses < r.maxUses)
    .map((r) => ({ inviteId: r.id, kind: r.kind, groupId: r.groupId, uses: r.uses, maxUses: r.maxUses, expiresAt: r.expiresAt }));
}

/** 招待コードが今使えるなら、その招待の ID（招待制の登録で、登録を始める前に確かめる） */
export async function usableInviteId(ctx: Ctx, code: string): Promise<string> {
  return (await findUsable(ctx, code)).row.id;
}

export function isInviteUsable(ctx: Ctx, inviteId: string): boolean {
  const row = ctx.db.select().from(invites).where(eq(invites.id, inviteId)).get();
  return !!row && !row.revokedAt && row.expiresAt > ctx.now.toISOString() && row.uses < row.maxUses && !!getPerson(ctx, row.inviterId);
}
