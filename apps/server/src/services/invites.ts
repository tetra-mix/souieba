/**
 * 招待リンク。友だち（接続）とグループの2種類。
 * コードはハッシュだけを持ち、URL のフラグメント（#）に入れて渡す（サーバのアクセスログや Referer に残さない）。
 */
import { and, eq, isNull, sql } from "drizzle-orm";
import { invites } from "../db/schema.ts";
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
    // 名簿を見られるのは参加者だけなので、招待できるのもグループの参加者に限る
    if (!membership(ctx, opts.groupId, me)) throw notFound("グループ");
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

async function findUsable(ctx: Ctx, code: string) {
  if (!/^inv_[A-Za-z0-9_-]{20,64}$/.test(code)) throw notFound("招待");
  const row = ctx.db
    .select()
    .from(invites)
    .where(eq(invites.codeHash, await sha256(code)))
    .get();
  if (!row) throw notFound("招待");
  if (row.revokedAt || row.expiresAt <= ctx.now.toISOString() || row.uses >= row.maxUses) throw gone("invite_expired", "この招待は使えなくなりました。招待した人に新しいリンクを頼んでください");
  const inviter = getPerson(ctx, row.inviterId);
  if (!inviter) throw gone("invite_expired", "この招待は使えなくなりました");
  return { row, inviter };
}

/** 招待を開いたときに見せる内容（ログイン前でも見られる。招待者・グループ名・参加するプロジェクト） */
export async function previewInvite(ctx: Ctx, code: string) {
  const { row, inviter } = await findUsable(ctx, code);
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
  const { row } = await findUsable(ctx, code);
  if (row.inviterId === me) throw badRequest("own_invite", "自分の招待は受け入れられません");
  return ctx.db.transaction(() => {
    // 同時に受け入れられても上限を超えないよう、数え直してから増やす
    const updated = ctx.db
      .update(invites)
      .set({ uses: sql`${invites.uses} + 1` })
      .where(and(eq(invites.id, row.id), sql`${invites.uses} < ${invites.maxUses}`))
      .returning({ id: invites.id })
      .all();
    if (updated.length === 0) throw gone("invite_expired", "この招待は使えなくなりました");
    if (row.kind === "connection") {
      connectByInvite(ctx, row.inviterId, me);
      return { kind: "connection" as const, personId: row.inviterId };
    }
    if (!row.groupId || !membership(ctx, row.groupId, row.inviterId)) throw forbidden("この招待は使えなくなりました");
    joinGroup(ctx, me, row.groupId, JSON.parse(row.groupProjectIds) as string[]);
    audit(ctx, { actorId: me, action: "invite.accept", target: row.id });
    return { kind: "group" as const, groupId: row.groupId };
  });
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
