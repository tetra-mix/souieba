/**
 * 保持期間の処理（毎日 cron で呼ぶ）。設計書 7 章の既定値:
 *  Shared Context 90 日・Delivery 30 日・監査 180 日・削除したアカウントは 30 日以内に物理削除。
 *  初期設定の途中の状態は 24 時間で消す。
 *  期限切れの登録・ログインの途中の状態（Passkey のチャレンジ）・認可コード・トークン・セッション・0.8 までの確認待ちも消す。
 *  改善のための記録は 90 日、対応済み・見送りにした改善要求は 180 日で消す。
 */
import { and, eq, inArray, isNotNull, lt, notInArray, or, sql } from "drizzle-orm";
import type { DB } from "./db/index.ts";
import { ANALYSIS_RETENTION_DAYS, FEEDBACK_RETENTION_DAYS } from "./services/improvement.ts";
import {
  accounts,
  activityDays,
  agentConnections,
  analysisRecords,
  auditEvents,
  authFlows,
  bindings,
  deliveries,
  eventOutbox,
  feedback,
  invites,
  oauthClients,
  oauthCodes,
  oauthTokens,
  onboardingOperations,
  onboardingSessions,
  pendingActions,
  persons,
  sharedContexts,
  shareSettingsHistory,
  subscriptions,
  webSessions,
} from "./db/schema.ts";
import { DAY_MS } from "./lib/time.ts";

export const RETENTION = {
  contextDays: 90,
  deliveryDays: 30,
  auditDays: 180,
  deletedAccountDays: 30,
  settingsHistoryDays: 180,
  activityDays: 90,
};

const ago = (now: Date, days: number) => new Date(now.getTime() - days * DAY_MS).toISOString();

export function runRetention(db: DB, now: Date) {
  const n = now.toISOString();
  // DO SQLite は rowsWritten、テストの node:sqlite は changes を返す
  const count = (r: unknown) => {
    const x = r as { rowsWritten?: number; changes?: number } | undefined;
    return x?.rowsWritten ?? x?.changes ?? 0;
  };
  return db.transaction(() => {
    const out: Record<string, number> = {};
    // 期限を過ぎた近況は本文を消す（配信からはすでに外れている）
    db.update(sharedContexts).set({ body: null }).where(and(lt(sharedContexts.expiresAt, n), isNotNull(sharedContexts.body))).run();
    db.update(deliveries).set({ renderedBody: null, status: sql`CASE WHEN ${deliveries.status} = 'pending' THEN 'skipped' ELSE ${deliveries.status} END` }).where(and(lt(deliveries.expiresAt, n), isNotNull(deliveries.renderedBody))).run();
    out.contexts = count(db.delete(sharedContexts).where(lt(sharedContexts.createdAt, ago(now, RETENTION.contextDays))).run());
    out.deliveries = count(db.delete(deliveries).where(lt(deliveries.createdAt, ago(now, RETENTION.deliveryDays))).run());
    out.audit = count(db.delete(auditEvents).where(lt(auditEvents.createdAt, ago(now, RETENTION.auditDays))).run());
    out.analysisRecords = count(db.delete(analysisRecords).where(lt(analysisRecords.createdAt, ago(now, ANALYSIS_RETENTION_DAYS))).run());
    db.delete(activityDays).where(lt(activityDays.day, ago(now, RETENTION.activityDays).slice(0, 10))).run();
    db.delete(feedback).where(lt(feedback.resolvedAt, ago(now, FEEDBACK_RETENTION_DAYS))).run();
    db.delete(shareSettingsHistory).where(lt(shareSettingsHistory.createdAt, ago(now, RETENTION.settingsHistoryDays))).run();
    db.delete(authFlows).where(lt(authFlows.expiresAt, n)).run();
    db.delete(oauthCodes).where(lt(oauthCodes.expiresAt, n)).run();
    db.delete(oauthTokens).where(or(lt(oauthTokens.expiresAt, n), lt(oauthTokens.revokedAt, ago(now, 1)))).run();
    // 初期設定の途中の状態（招待リンクを暗号化して持つ）は、期限（24時間）で消す
    db.delete(onboardingSessions).where(lt(onboardingSessions.expiresAt, n)).run();
    db.delete(onboardingOperations).where(notInArray(onboardingOperations.sessionId, db.select({ id: onboardingSessions.id }).from(onboardingSessions))).run();
    db.delete(webSessions).where(lt(webSessions.expiresAt, n)).run();
    db.update(pendingActions).set({ status: "expired" }).where(and(eq(pendingActions.status, "pending"), lt(pendingActions.expiresAt, n))).run();
    db.delete(pendingActions).where(lt(pendingActions.createdAt, ago(now, 30))).run();
    db.update(subscriptions).set({ status: "stopped", updatedAt: n }).where(and(eq(subscriptions.status, "active"), lt(subscriptions.expiresAt, n))).run();
    db.delete(subscriptions).where(and(eq(subscriptions.status, "stopped"), lt(subscriptions.updatedAt, ago(now, 30)))).run();
    db.delete(eventOutbox).where(and(inArray(eventOutbox.status, ["sent", "failed", "dropped"]), lt(eventOutbox.createdAt, ago(now, 7)))).run();
    db.delete(invites).where(lt(invites.expiresAt, ago(now, 30))).run();
    db.delete(bindings).where(lt(bindings.deletedAt, ago(now, 30))).run();
    // 接続のない DCR のクライアントは 30 日で消す
    db.run(
      sql`DELETE FROM ${oauthClients} WHERE ${oauthClients.createdAt} < ${ago(now, 30)} AND NOT EXISTS (SELECT 1 FROM ${agentConnections} WHERE ${agentConnections.clientId} = ${oauthClients.id} AND ${agentConnections.revokedAt} IS NULL)`,
    );
    // 削除したアカウント: 匿名化した行も期限で消す（監査の actor_id は ID のまま残る）
    const old = ago(now, RETENTION.deletedAccountDays);
    db.delete(persons).where(lt(persons.deletedAt, old)).run();
    out.accounts = count(db.delete(accounts).where(lt(accounts.deletedAt, old)).run());
    db.delete(agentConnections).where(lt(agentConnections.revokedAt, ago(now, 90))).run();
    return out;
  });
}
