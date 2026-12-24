/**
 * アカウントの作成・削除・エクスポート、AI ホストとの接続の一覧と取り消し（FR-01, FR-02, FR-12）。
 * 削除は、その場で配信を止めて本文・認証情報を消し、監査に要る ID だけを匿名化して残す。残りは保持期間の処理で消す。
 */
import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import {
  accounts,
  activityDays,
  agentConnections,
  auditEvents,
  bindings,
  connections,
  deliveries,
  groupMembers,
  groups,
  hostPersistence,
  invites,
  oauthClients,
  oauthCodes,
  oauthTokens,
  onboardingOperations,
  onboardingSessions,
  passkeys,
  pendingActions,
  persons,
  projects,
  shareSettings,
  sharedContexts,
  subscriptions,
  webSessions,
} from "../db/schema.ts";
import { MAX_BOUND_PARAMS, chunks } from "../db/index.ts";
import { newId } from "../lib/crypto.ts";
import { badRequest, gone, notFound } from "../errors.ts";
import { audit } from "./audit.ts";
import { consumeInvite } from "./invites.ts";
import { listConnections } from "./connections.ts";
import type { Ctx } from "./context.ts";
import { stopSubscriptionsForConnection } from "./events.ts";
import { listMyGroups } from "./groups.ts";
import { deleteImprovementDataOf, improvementStatus, listMyFeedback } from "./improvement.ts";
import { newHandle, validDisplayName } from "./persons.ts";
import { contextHistory } from "./settings.ts";
import { listBindings, listProjects } from "./projects.ts";
import { readSettings } from "./policy.ts";

export function countAccounts(ctx: Ctx): number {
  return ctx.db.select({ n: sql<number>`count(*)` }).from(accounts).where(isNull(accounts.deletedAt)).get()?.n ?? 0;
}

export function activeAccount(ctx: Ctx, accountId: string) {
  return ctx.db
    .select()
    .from(accounts)
    .where(and(eq(accounts.id, accountId), isNull(accounts.deletedAt)))
    .get();
}

export function personOfAccount(ctx: Ctx, accountId: string) {
  return ctx.db
    .select()
    .from(persons)
    .where(and(eq(persons.accountId, accountId), isNull(persons.deletedAt)))
    .get();
}

export function createAccount(ctx: Ctx, rawName: string, accountId = newId("acc"), signupInviteId: string | null = null) {
  const displayName = validDisplayName(rawName);
  if (countAccounts(ctx) >= ctx.config.maxAccounts) throw badRequest("registration_full", "Beta の登録が上限に達しました");
  const personId = newId("per");
  const now = ctx.now.toISOString();
  ctx.db.transaction(() => {
    if (signupInviteId && !consumeInvite(ctx, signupInviteId)) throw gone("invite_expired", "招待リンクが使えなくなりました。招待した人に新しいリンクを頼んでください");
    ctx.db.insert(accounts).values({ id: accountId, signupInviteId, createdAt: now }).run();
    ctx.db.insert(persons).values({ id: personId, accountId, displayName, handle: newHandle(ctx), improvementOptIn: false, createdAt: now }).run();
  });
  audit(ctx, { actorId: personId, action: "account.create", target: accountId });
  return { accountId, personId };
}

export function listAgentConnections(ctx: Ctx, accountId: string) {
  return ctx.db
    .select({
      connectionId: agentConnections.id,
      clientName: oauthClients.name,
      clientId: agentConnections.clientId,
      scope: agentConnections.scope,
      createdAt: agentConnections.createdAt,
      lastUsedAt: agentConnections.lastUsedAt,
    })
    .from(agentConnections)
    .leftJoin(oauthClients, eq(oauthClients.id, agentConnections.clientId))
    .where(and(eq(agentConnections.accountId, accountId), isNull(agentConnections.revokedAt)))
    .orderBy(desc(agentConnections.createdAt))
    .all()
    .map((r) => ({ ...r, clientName: r.clientName ?? "不明な AI ホスト", scopes: r.scope.split(" ").filter(Boolean) }));
}

/** AI ホストとの接続を取り消す。トークン・購読を止め、その接続の紐づけも消す */
export function revokeAgentConnection(ctx: Ctx, accountId: string, personId: string, connectionId: string) {
  const c = ctx.db
    .select()
    .from(agentConnections)
    .where(and(eq(agentConnections.id, connectionId), eq(agentConnections.accountId, accountId)))
    .get();
  if (!c || c.revokedAt) throw notFound("接続");
  const now = ctx.now.toISOString();
  ctx.db.transaction(() => {
    ctx.db.update(agentConnections).set({ revokedAt: now }).where(eq(agentConnections.id, connectionId)).run();
    ctx.db.update(oauthTokens).set({ revokedAt: now }).where(and(eq(oauthTokens.connectionId, connectionId), isNull(oauthTokens.revokedAt))).run();
    stopSubscriptionsForConnection(ctx, connectionId);
    // つなぎ直したときに、前に保存したという報告を引き継がない
    ctx.db.delete(hostPersistence).where(eq(hostPersistence.connectionId, connectionId)).run();
    deleteOnboarding(ctx, personId, connectionId);
    // 取り消す前に出した、まだ使っていない認可コードも使えなくする
    ctx.db.delete(oauthCodes).where(and(eq(oauthCodes.accountId, accountId), eq(oauthCodes.clientId, c.clientId))).run();
    const ids = ctx.db
      .select({ id: bindings.id })
      .from(bindings)
      .where(and(eq(bindings.connectionId, connectionId), isNull(bindings.deletedAt)))
      .all()
      .map((r) => r.id);
    for (const part of chunks(ids, MAX_BOUND_PARAMS - 10)) {
      ctx.db.update(bindings).set({ deletedAt: now }).where(inArray(bindings.id, part)).run();
      ctx.db.delete(shareSettings).where(and(eq(shareSettings.scopeType, "thread"), inArray(shareSettings.scopeId, part))).run();
    }
  });
  audit(ctx, { actorId: personId, action: "agent_connection.revoke", target: connectionId });
}

/** 初期設定の途中の状態を消す（connectionId を省くと、その人のすべて） */
function deleteOnboarding(ctx: Ctx, personId: string, connectionId?: string) {
  const mine = and(eq(onboardingSessions.personId, personId), connectionId ? eq(onboardingSessions.connectionId, connectionId) : undefined);
  ctx.db.delete(onboardingOperations).where(inArray(onboardingOperations.sessionId, ctx.db.select({ id: onboardingSessions.id }).from(onboardingSessions).where(mine))).run();
  ctx.db.delete(onboardingSessions).where(mine).run();
}

/**
 * AI ホストに渡したトークン・未使用の認可コード・購読をすべて無効にする（アカウントの削除で使う）。
 */
function endAgentSessions(ctx: Ctx, accountId: string) {
  const now = ctx.now.toISOString();
  const mine = ctx.db.select({ id: agentConnections.id }).from(agentConnections).where(eq(agentConnections.accountId, accountId));
  const ids = mine.all().map((r) => r.id);
  // 呼び出し側のトランザクションの中でも使うので、ここでは開かない（await を挟まないので途中で別の要求は入らない）
  ctx.db.update(oauthTokens).set({ revokedAt: now }).where(and(inArray(oauthTokens.connectionId, mine), isNull(oauthTokens.revokedAt))).run();
  ctx.db.delete(oauthCodes).where(eq(oauthCodes.accountId, accountId)).run();
  for (const id of ids) stopSubscriptionsForConnection(ctx, id);
}

/** 本人のデータの書き出し（JSON） */
export function exportAccount(ctx: Ctx, accountId: string, personId: string) {
  const person = ctx.db.select().from(persons).where(eq(persons.id, personId)).get();
  const account = ctx.db.select().from(accounts).where(eq(accounts.id, accountId)).get();
  const projectList = listProjects(ctx, personId).map((p) => ({ ...p, settings: readSettings(ctx, { type: "project", id: p.projectId }) }));
  const threads = listBindings(ctx, personId).map((b) => ({ ...b, settings: readSettings(ctx, { type: "thread", id: b.bindingId }) }));
  const received = ctx.db
    .select({ deliveryId: deliveries.id, contextId: deliveries.contextId, status: deliveries.status, createdAt: deliveries.createdAt, toldAt: deliveries.toldAt })
    .from(deliveries)
    .where(eq(deliveries.recipientId, personId))
    .all();
  const auditLog = ctx.db
    .select({ action: auditEvents.action, target: auditEvents.target, decision: auditEvents.decision, reason: auditEvents.reason, createdAt: auditEvents.createdAt })
    .from(auditEvents)
    .where(eq(auditEvents.actorId, personId))
    .orderBy(desc(auditEvents.createdAt))
    .limit(1000)
    .all();
  return {
    exportedAt: ctx.now.toISOString(),
    account: { accountId, createdAt: account?.createdAt },
    person: { personId, displayName: person?.displayName, createdAt: person?.createdAt },
    passkeys: ctx.db.select({ name: passkeys.name, createdAt: passkeys.createdAt, lastUsedAt: passkeys.lastUsedAt }).from(passkeys).where(eq(passkeys.accountId, accountId)).all(),
    agentConnections: listAgentConnections(ctx, accountId),
    hostPersistence: ctx.db.select().from(hostPersistence).where(eq(hostPersistence.personId, personId)).all(),
    connections: listConnections(ctx, personId),
    groups: listMyGroups(ctx, personId),
    projects: projectList,
    threads,
    sharedContexts: contextHistory(ctx, personId, 100),
    receivedDeliveries: received,
    improvement: improvementStatus(ctx, personId),
    feedback: listMyFeedback(ctx, personId, 100),
    auditLog,
  };
}

/**
 * アカウントを削除する（FR-12）。新規の取得・Push・履歴表示から即座に外し、本文と認証情報を消す。
 * Person・アカウントの行は匿名化して残し（監査の ID のため）、保持期間の処理で物理削除する
 */
export function deleteAccount(ctx: Ctx, accountId: string, personId: string) {
  const now = ctx.now.toISOString();
  ctx.db.transaction(() => {
    const myContexts = ctx.db.select({ id: sharedContexts.id }).from(sharedContexts).where(eq(sharedContexts.ownerId, personId));
    ctx.db.update(deliveries).set({ status: "revoked" }).where(and(inArray(deliveries.contextId, myContexts), eq(deliveries.status, "pending"))).run();
    ctx.db.update(deliveries).set({ renderedBody: null }).where(inArray(deliveries.contextId, myContexts)).run();
    ctx.db.update(sharedContexts).set({ status: "deleted", body: null }).where(eq(sharedContexts.ownerId, personId)).run();
    ctx.db.delete(deliveries).where(eq(deliveries.recipientId, personId)).run();
    ctx.db.update(connections).set({ status: "revoked", updatedAt: now }).where(and(or(eq(connections.personA, personId), eq(connections.personB, personId)), inArray(connections.status, ["pending", "accepted"]))).run();
    ctx.db.update(groupMembers).set({ state: "left", updatedAt: now }).where(eq(groupMembers.personId, personId)).run();
    ctx.db.update(groups).set({ deletedAt: now }).where(and(eq(groups.ownerId, personId), isNull(groups.deletedAt))).run();
    ctx.db.update(invites).set({ revokedAt: now }).where(and(eq(invites.inviterId, personId), isNull(invites.revokedAt))).run();
    ctx.db.update(projects).set({ deletedAt: now }).where(eq(projects.personId, personId)).run();
    ctx.db.update(bindings).set({ deletedAt: now }).where(eq(bindings.personId, personId)).run();
    ctx.db.delete(shareSettings).where(eq(shareSettings.ownerId, personId)).run();
    // 0.8 までの確認待ち（変更の中身を持つ）も消す
    ctx.db.delete(pendingActions).where(eq(pendingActions.personId, personId)).run();
    ctx.db.update(subscriptions).set({ status: "stopped", updatedAt: now }).where(eq(subscriptions.personId, personId)).run();
    deleteImprovementDataOf(ctx, personId);
    deleteOnboarding(ctx, personId);
    ctx.db.delete(hostPersistence).where(eq(hostPersistence.personId, personId)).run();
    endAgentSessions(ctx, accountId);
    ctx.db.update(agentConnections).set({ revokedAt: now }).where(and(eq(agentConnections.accountId, accountId), isNull(agentConnections.revokedAt))).run();
    ctx.db.delete(passkeys).where(eq(passkeys.accountId, accountId)).run();
    ctx.db.delete(webSessions).where(eq(webSessions.accountId, accountId)).run();
    ctx.db.delete(activityDays).where(eq(activityDays.accountId, accountId)).run();
    ctx.db.update(persons).set({ displayName: "削除されたユーザー", handle: null, discoverable: false, deletedAt: now }).where(eq(persons.id, personId)).run();
    ctx.db.update(accounts).set({ deletedAt: now }).where(eq(accounts.id, accountId)).run();
  });
  audit(ctx, { actorId: personId, action: "account.delete", target: accountId });
}
