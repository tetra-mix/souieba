/**
 * 自分の Project と、会話（スレッド）の紐づけ。
 * 紐づけは AI ホストとの接続ごとに持ち、他の接続・アカウントの紐づけは使えない（クライアントの自己申告だけで宛先を決めないため）。
 */
import { and, eq, isNull } from "drizzle-orm";
import { bindings, projects, shareSettings } from "../db/schema.ts";
import { newId } from "../lib/crypto.ts";
import { badRequest, notFound } from "../errors.ts";
import { audit } from "./audit.ts";
import type { Ctx } from "./context.ts";
import { checkName, describeReasons } from "./safety.ts";

const MAX_PROJECTS = 100;

export function validProjectName(raw: string): string {
  const r = checkName(raw, 60);
  if (!r.ok) throw badRequest("invalid_name", `プロジェクト名に使えないものが含まれています（${describeReasons(r.reasons)}）`);
  return r.text;
}

export function listProjects(ctx: Ctx, me: string) {
  return ctx.db
    .select({ projectId: projects.id, name: projects.name, createdAt: projects.createdAt })
    .from(projects)
    .where(and(eq(projects.personId, me), isNull(projects.deletedAt)))
    .all();
}

export function requireProject(ctx: Ctx, me: string, projectId: string) {
  const p = ctx.db
    .select()
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.personId, me), isNull(projects.deletedAt)))
    .get();
  if (!p) throw notFound("プロジェクト");
  return p;
}

export function findProjectByName(ctx: Ctx, me: string, name: string) {
  const n = name.normalize("NFKC").trim();
  return listProjects(ctx, me).find((p) => p.name === n);
}

export function createProject(ctx: Ctx, me: string, rawName: string) {
  const name = validProjectName(rawName);
  if (findProjectByName(ctx, me, name)) throw badRequest("duplicate", "同じ名前のプロジェクトがあります");
  if (listProjects(ctx, me).length >= MAX_PROJECTS) throw badRequest("limit_reached", "プロジェクトの数の上限です");
  const id = newId("prj");
  ctx.db.insert(projects).values({ id, personId: me, name, createdAt: ctx.now.toISOString() }).run();
  audit(ctx, { actorId: me, action: "project.create", target: id });
  return { projectId: id, name };
}

export function renameProject(ctx: Ctx, me: string, projectId: string, rawName: string) {
  requireProject(ctx, me, projectId);
  const name = validProjectName(rawName);
  const dup = findProjectByName(ctx, me, name);
  if (dup && dup.projectId !== projectId) throw badRequest("duplicate", "同じ名前のプロジェクトがあります");
  ctx.db.update(projects).set({ name }).where(eq(projects.id, projectId)).run();
}

/** Project を消す。紐づけと共有設定も消え、以降その Project からは配信しない（送った近況の撤回は別に行う） */
export function deleteProject(ctx: Ctx, me: string, projectId: string) {
  requireProject(ctx, me, projectId);
  const now = ctx.now.toISOString();
  ctx.db.transaction(() => {
    ctx.db.update(projects).set({ deletedAt: now }).where(eq(projects.id, projectId)).run();
    const bs = ctx.db.select({ id: bindings.id }).from(bindings).where(eq(bindings.projectId, projectId)).all();
    ctx.db.update(bindings).set({ deletedAt: now }).where(eq(bindings.projectId, projectId)).run();
    ctx.db.delete(shareSettings).where(and(eq(shareSettings.scopeType, "project"), eq(shareSettings.scopeId, projectId))).run();
    for (const b of bs) ctx.db.delete(shareSettings).where(and(eq(shareSettings.scopeType, "thread"), eq(shareSettings.scopeId, b.id))).run();
  });
  audit(ctx, { actorId: me, action: "project.delete", target: projectId });
}

/**
 * 会話を Project に紐づける。共有設定は変えない。
 * workKey（ホストが渡す会話・作業場所の識別子）があれば、同じ接続・同じ workKey の紐づけを使い回す
 */
export function bindWork(ctx: Ctx, me: string, connectionId: string, projectId: string, workKey: string | null, label: string) {
  requireProject(ctx, me, projectId);
  const now = ctx.now.toISOString();
  if (workKey) {
    const existing = ctx.db
      .select()
      .from(bindings)
      .where(and(eq(bindings.connectionId, connectionId), eq(bindings.workKey, workKey), isNull(bindings.deletedAt)))
      .get();
    if (existing) {
      ctx.db.update(bindings).set({ projectId, label, lastUsedAt: now }).where(eq(bindings.id, existing.id)).run();
      if (existing.projectId !== projectId) {
        // 別の Project に付け替えたら、スレッドの設定は引き継がない
        ctx.db.delete(shareSettings).where(and(eq(shareSettings.scopeType, "thread"), eq(shareSettings.scopeId, existing.id))).run();
      }
      audit(ctx, { actorId: me, action: "project.bind", target: existing.id });
      return existing.id;
    }
  }
  const id = newId("thr");
  ctx.db.insert(bindings).values({ id, personId: me, connectionId, projectId, workKey, label, createdAt: now, lastUsedAt: now }).run();
  audit(ctx, { actorId: me, action: "project.bind", target: id });
  return id;
}

/** 紐づけを使う。本人の、同じ AI ホスト接続で作ったものだけ */
export function requireBinding(ctx: Ctx, me: string, connectionId: string | null, bindingId: string) {
  const b = ctx.db
    .select()
    .from(bindings)
    .where(and(eq(bindings.id, bindingId), eq(bindings.personId, me), isNull(bindings.deletedAt)))
    .get();
  if (!b || (connectionId !== null && b.connectionId !== connectionId)) {
    throw notFound("紐づけ（souieba_project_bind で会話を Project に紐づけてください）");
  }
  requireProject(ctx, me, b.projectId);
  return b;
}

export function listBindings(ctx: Ctx, me: string) {
  return ctx.db
    .select({ bindingId: bindings.id, projectId: bindings.projectId, label: bindings.label, lastUsedAt: bindings.lastUsedAt })
    .from(bindings)
    .where(and(eq(bindings.personId, me), isNull(bindings.deletedAt)))
    .all();
}

export function unbind(ctx: Ctx, me: string, bindingId: string) {
  const b = requireBinding(ctx, me, null, bindingId);
  ctx.db.update(bindings).set({ deletedAt: ctx.now.toISOString() }).where(eq(bindings.id, b.id)).run();
  ctx.db.delete(shareSettings).where(and(eq(shareSettings.scopeType, "thread"), eq(shareSettings.scopeId, b.id))).run();
  audit(ctx, { actorId: me, action: "project.unbind", target: b.id });
}
