/**
 * グループ（Discord のサーバーにあたる）。チャンネルは持たない（0.9 でグループだけにした）。
 * 招待で参加する。要らなくなったらミュートする（メンバーのまま、このグループ宛ての近況を受け取らない）。
 * ロールは owner（作った人。1人）・admin（招待・メンバー・方針の管理）・member。名簿は同じグループの参加者だけが見られる。
 */
import { and, eq, inArray, isNull } from "drizzle-orm";
import { groupMembers, groups, invites } from "../db/schema.ts";
import { newId } from "../lib/crypto.ts";
import { badRequest, forbidden, notFound } from "../errors.ts";
import { audit } from "./audit.ts";
import type { Ctx } from "./context.ts";
import { displayNames, handles } from "./persons.ts";
import { CLASSIFICATIONS, type Classification } from "./policy-types.ts";
import { checkName, describeReasons } from "./safety.ts";

const MAX_GROUPS_PER_PERSON = 50;

export function validName(raw: string, what: string): string {
  const r = checkName(raw, 60);
  if (!r.ok) throw badRequest("invalid_name", `${what}に使えないものが含まれています（${describeReasons(r.reasons)}）`);
  return r.text;
}

export function activeGroup(ctx: Ctx, groupId: string) {
  return ctx.db.select().from(groups).where(and(eq(groups.id, groupId), isNull(groups.deletedAt))).get();
}

export function membership(ctx: Ctx, groupId: string, personId: string) {
  const m = ctx.db
    .select()
    .from(groupMembers)
    .where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.personId, personId)))
    .get();
  return m?.state === "active" && activeGroup(ctx, groupId) ? m : undefined;
}

function requireMember(ctx: Ctx, groupId: string, personId: string) {
  const m = membership(ctx, groupId, personId);
  if (!m) throw notFound("グループ");
  return m;
}

function requireOwner(ctx: Ctx, groupId: string, personId: string) {
  const m = requireMember(ctx, groupId, personId);
  if (m.role !== "owner") throw forbidden("グループのオーナーだけができる操作です");
  return m;
}

/** オーナーか管理者（招待・メンバー・方針の管理ができる） */
export function requireAdmin(ctx: Ctx, groupId: string, personId: string) {
  const m = requireMember(ctx, groupId, personId);
  if (m.role !== "owner" && m.role !== "admin") throw forbidden("グループのオーナーか管理者だけができる操作です");
  return m;
}

/** 参加中のグループの ID */
export function myGroupIds(ctx: Ctx, personId: string): string[] {
  const rows = ctx.db
    .select({ groupId: groupMembers.groupId })
    .from(groupMembers)
    .innerJoin(groups, eq(groups.id, groupMembers.groupId))
    .where(and(eq(groupMembers.personId, personId), eq(groupMembers.state, "active"), isNull(groups.deletedAt)))
    .all();
  return rows.map((r) => r.groupId);
}

/** グループ宛ての近況を受け取るメンバー（ミュートしていない人） */
export function receivingMemberIds(ctx: Ctx, groupId: string): string[] {
  if (!activeGroup(ctx, groupId)) return [];
  return ctx.db
    .select({ personId: groupMembers.personId })
    .from(groupMembers)
    .where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.state, "active"), eq(groupMembers.muted, false)))
    .all()
    .map((r) => r.personId);
}

/** 二人がともに参加しているグループ */
export function sharedGroupIds(ctx: Ctx, x: string, y: string): string[] {
  const mine = new Set(myGroupIds(ctx, x));
  return myGroupIds(ctx, y).filter((g) => mine.has(g));
}

export function sharesActiveGroup(ctx: Ctx, x: string, y: string): boolean {
  return sharedGroupIds(ctx, x, y).length > 0;
}

export function deniedClassifications(ctx: Ctx, groupId: string): Classification[] {
  const g = activeGroup(ctx, groupId);
  return g ? (JSON.parse(g.deniedClassifications) as Classification[]) : [];
}

export function createGroup(ctx: Ctx, me: string, rawName: string) {
  const name = validName(rawName, "グループ名");
  if (myGroupIds(ctx, me).length >= MAX_GROUPS_PER_PERSON) throw badRequest("limit_reached", "参加できるグループの数の上限です");
  const id = newId("grp");
  const now = ctx.now.toISOString();
  ctx.db.transaction(() => {
    ctx.db.insert(groups).values({ id, name, ownerId: me, createdAt: now }).run();
    ctx.db.insert(groupMembers).values({ groupId: id, personId: me, role: "owner", state: "active", createdAt: now, updatedAt: now }).run();
  });
  audit(ctx, { actorId: me, action: "group.create", target: id });
  return { groupId: id, name };
}

export function renameGroup(ctx: Ctx, me: string, groupId: string, rawName: string) {
  requireAdmin(ctx, groupId, me);
  const name = validName(rawName, "グループ名");
  ctx.db.update(groups).set({ name }).where(eq(groups.id, groupId)).run();
  audit(ctx, { actorId: me, action: "group.rename", target: groupId });
  return { groupId, name };
}

/** ロールを変える（オーナーだけ）。admin・member の付け替えと、オーナーの譲渡 */
export function setRole(ctx: Ctx, me: string, groupId: string, personId: string, role: "owner" | "admin" | "member") {
  requireOwner(ctx, groupId, me);
  if (personId === me) throw badRequest("invalid_target", "自分のロールは変えられません。オーナーを譲るときは、相手を owner にしてください");
  requireMember(ctx, groupId, personId);
  const now = ctx.now.toISOString();
  const set = (pid: string, r: "owner" | "admin" | "member") =>
    ctx.db.update(groupMembers).set({ role: r, updatedAt: now }).where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.personId, pid))).run();
  ctx.db.transaction(() => {
    set(personId, role);
    if (role === "owner") {
      // オーナーは1人。譲ったら自分は管理者になる
      set(me, "admin");
      ctx.db.update(groups).set({ ownerId: personId }).where(eq(groups.id, groupId)).run();
    }
  });
  audit(ctx, { actorId: me, action: "group.set_role", target: groupId, reason: role });
}

export function setGroupPolicy(ctx: Ctx, me: string, groupId: string, denied: Classification[]) {
  requireAdmin(ctx, groupId, me);
  const valid = [...new Set(denied)].filter((c) => CLASSIFICATIONS.includes(c));
  ctx.db.update(groups).set({ deniedClassifications: JSON.stringify(valid) }).where(eq(groups.id, groupId)).run();
  audit(ctx, { actorId: me, action: "group.policy", target: groupId });
}

/**
 * グループに参加する（招待の受け入れから呼ぶ）。抜けた人も招待で戻れる（ミュートは外れる）。
 * 外された人は、広く配られるリンクでは戻れない。オーナー・管理者が外したあとにその人を名指しで招待したとき
 * （invitedAt が外された時刻以降）だけ戻れる。外す前の名指しの招待は removeMember で取り消す
 */
export function joinGroup(ctx: Ctx, personId: string, groupId: string, opts: { invitedAt?: string } = {}) {
  const g = activeGroup(ctx, groupId);
  if (!g) throw notFound("グループ");
  const now = ctx.now.toISOString();
  const existing = ctx.db
    .select()
    .from(groupMembers)
    .where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.personId, personId)))
    .get();
  if (existing?.state === "removed" && !(opts.invitedAt && opts.invitedAt >= existing.updatedAt)) throw forbidden("このグループには参加できません");
  if (existing?.state !== "active" && myGroupIds(ctx, personId).length >= MAX_GROUPS_PER_PERSON) {
    throw badRequest("limit_reached", "参加できるグループの数の上限です");
  }
  if (!existing) {
    ctx.db.insert(groupMembers).values({ groupId, personId, role: "member", state: "active", createdAt: now, updatedAt: now }).run();
  } else if (existing.state !== "active") {
    ctx.db
      .update(groupMembers)
      .set({ state: "active", muted: false, updatedAt: now })
      .where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.personId, personId)))
      .run();
  }
  audit(ctx, { actorId: personId, action: "group.join", target: groupId });
}

export function leaveGroup(ctx: Ctx, me: string, groupId: string) {
  const m = requireMember(ctx, groupId, me);
  const now = ctx.now.toISOString();
  ctx.db.transaction(() => {
    if (m.role === "owner") {
      // オーナーが抜けるときは、グループごと閉じる。残したいときは、先に setRole でオーナーを譲る
      ctx.db.update(groups).set({ deletedAt: now }).where(eq(groups.id, groupId)).run();
    }
    ctx.db
      .update(groupMembers)
      .set({ state: "left", updatedAt: now })
      .where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.personId, me)))
      .run();
  });
  audit(ctx, { actorId: me, action: m.role === "owner" ? "group.close" : "group.leave", target: groupId });
}

export function removeMember(ctx: Ctx, me: string, groupId: string, personId: string) {
  const mine = requireAdmin(ctx, groupId, me);
  if (personId === me) throw badRequest("invalid_target", "自分は外せません。グループを閉じるときは退出してください");
  const target = requireMember(ctx, groupId, personId);
  // 管理者が外せるのはメンバーだけ（オーナー・ほかの管理者は外せない）
  if (target.role === "owner" || (target.role === "admin" && mine.role !== "owner")) throw forbidden("この人は外せません");
  const now = ctx.now.toISOString();
  ctx.db.transaction(() => {
    ctx.db
      .update(groupMembers)
      .set({ state: "removed", updatedAt: now })
      .where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.personId, personId)))
      .run();
    // 外す前に届いていた名指しの招待で戻れないよう、取り消す
    ctx.db
      .update(invites)
      .set({ revokedAt: now })
      .where(and(eq(invites.groupId, groupId), eq(invites.inviteeId, personId), isNull(invites.revokedAt)))
      .run();
  });
  audit(ctx, { actorId: me, action: "group.remove_member", target: groupId });
}

/** グループをミュートする・解除する（メンバーのまま、グループ宛ての近況を受け取らない） */
export function setGroupMuted(ctx: Ctx, me: string, groupId: string, muted: boolean) {
  requireMember(ctx, groupId, me);
  ctx.db
    .update(groupMembers)
    .set({ muted, updatedAt: ctx.now.toISOString() })
    .where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.personId, me)))
    .run();
  audit(ctx, { actorId: me, action: muted ? "group.mute" : "group.unmute", target: groupId });
}

/** 参加中のグループと、その名簿（設定画面と AI 用） */
export function listMyGroups(ctx: Ctx, me: string) {
  const ids = myGroupIds(ctx, me);
  if (ids.length === 0) return [];
  const gs = ctx.db.select().from(groups).where(inArray(groups.id, ids)).all();
  return gs.map((g) => {
    const rows = ctx.db
      .select({ personId: groupMembers.personId, role: groupMembers.role })
      .from(groupMembers)
      .where(and(eq(groupMembers.groupId, g.id), eq(groupMembers.state, "active")))
      .all();
    const names = displayNames(ctx, rows.map((r) => r.personId));
    const hs = handles(ctx, rows.map((r) => r.personId));
    const mine = membership(ctx, g.id, me)!;
    return {
      groupId: g.id,
      name: g.name,
      role: mine.role,
      muted: mine.muted,
      deniedClassifications: JSON.parse(g.deniedClassifications) as Classification[],
      members: rows.filter((r) => names.has(r.personId)).map((r) => ({ personId: r.personId, displayName: names.get(r.personId)!, handle: hs.get(r.personId) ?? null, role: r.role })),
    };
  });
}
