/**
 * 管理画面（/admin）の中身。管理者は SOUIEBA_ADMIN_ACCOUNT_IDS で決める。
 *  - 概要: 人数（アクティブな人数を含む）・近況・届いた数・断った数・改善要求・ツールのエラーを期間で数える（全員の分。本文は使わない）
 *  - 近況: 「改善に協力する」がオンの人の分析用の記録。一覧は冒頭だけ、1件を開くと本文の全体で、開いたことを監査に残す
 *  - 改善要求: 一覧と状態の変更
 * 人は仮名（personId の HMAC）で出す。誰の記録かを知る必要があるときだけ、理由を書いて名前を出し、それも監査に残す。
 */
import { and, desc, eq, gt, gte, isNull, lt, sql } from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";
import { accounts, activityDays, agentConnections, analysisRecords, auditEvents, deliveries, feedback, persons, sharedContexts } from "../db/schema.ts";
import { b64url, hmacSha256 } from "../lib/crypto.ts";
import { DAY_MS } from "../lib/time.ts";
import { notFound } from "../errors.ts";
import { audit } from "./audit.ts";
import type { Ctx } from "./context.ts";
import { FEEDBACK_KIND_LABELS, FEEDBACK_STATUS_LABELS, type FeedbackKind, type FeedbackStatus } from "./improvement.ts";

export function isAdmin(ctx: Ctx, accountId: string): boolean {
  return ctx.config.adminAccountIds.has(accountId);
}

/** 管理画面に出す仮名。同じ人はいつも同じ仮名になるが、personId には戻せない */
export async function pseudonym(ctx: Ctx, personId: string): Promise<string> {
  return `u-${b64url(await hmacSha256(ctx.config.secretKey, `admin-pseudonym:${personId}`)).slice(0, 8)}`;
}

const count = (r: { n: number } | undefined) => r?.n ?? 0;
const since = (ctx: Ctx, days: number) => new Date(ctx.now.getTime() - days * DAY_MS).toISOString();

export function overview(ctx: Ctx, days: number) {
  const from = since(ctx, days);
  const db = ctx.db;
  const n = sql<number>`count(*)`;
  const day = (col: typeof sharedContexts.createdAt | typeof auditEvents.createdAt) => sql<string>`substr(${col}, 1, 10)`;

  const created = db
    .select({ day: day(sharedContexts.createdAt), n })
    .from(sharedContexts)
    .where(gt(sharedContexts.createdAt, from))
    .groupBy(day(sharedContexts.createdAt))
    .all();
  const rejected = db
    .select({ day: day(auditEvents.createdAt), n })
    .from(auditEvents)
    .where(and(eq(auditEvents.action, "context.create"), eq(auditEvents.decision, "deny"), gt(auditEvents.createdAt, from)))
    .groupBy(day(auditEvents.createdAt))
    .all();
  // アクティブ: 期間の初日（今日を含めて days 日）から、MCP か Web で認証が通った人
  const firstDay = new Date(ctx.now.getTime() - (days - 1) * DAY_MS).toISOString().slice(0, 10);
  const active = db
    .select({ day: activityDays.day, n })
    .from(activityDays)
    .where(gte(activityDays.day, firstDay))
    .groupBy(activityDays.day)
    .all();
  const byDay = new Map<string, { day: string; active: number; contexts: number; rejected: number }>();
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(ctx.now.getTime() - i * DAY_MS).toISOString().slice(0, 10);
    byDay.set(d, { day: d, active: 0, contexts: 0, rejected: 0 });
  }
  for (const r of active) if (byDay.has(r.day)) byDay.get(r.day)!.active = r.n;
  for (const r of created) if (byDay.has(r.day)) byDay.get(r.day)!.contexts = r.n;
  for (const r of rejected) if (byDay.has(r.day)) byDay.get(r.day)!.rejected = r.n;

  const toolErrors = db
    .select({ tool: auditEvents.target, code: auditEvents.reason, n })
    .from(auditEvents)
    .where(and(eq(auditEvents.action, "tool.error"), gt(auditEvents.createdAt, from)))
    .groupBy(auditEvents.target, auditEvents.reason)
    .orderBy(desc(n))
    .limit(20)
    .all();

  return {
    days,
    accounts: count(db.select({ n }).from(accounts).where(isNull(accounts.deletedAt)).get()),
    activeAccounts: count(
      db.select({ n: sql<number>`count(distinct ${activityDays.accountId})` }).from(activityDays).where(gte(activityDays.day, firstDay)).get(),
    ),
    newAccounts: count(db.select({ n }).from(accounts).where(and(isNull(accounts.deletedAt), gt(accounts.createdAt, from))).get()),
    connectedAccounts: count(
      db.select({ n: sql<number>`count(distinct ${agentConnections.accountId})` }).from(agentConnections).where(isNull(agentConnections.revokedAt)).get(),
    ),
    improvementOptIn: count(db.select({ n }).from(persons).where(and(isNull(persons.deletedAt), eq(persons.improvementOptIn, true))).get()),
    contexts: created.reduce((s, r) => s + r.n, 0),
    rejectedContexts: rejected.reduce((s, r) => s + r.n, 0),
    deliveries: count(db.select({ n }).from(deliveries).where(gt(deliveries.createdAt, from)).get()),
    told: count(db.select({ n }).from(deliveries).where(and(eq(deliveries.status, "told"), gt(deliveries.createdAt, from))).get()),
    newFeedback: count(db.select({ n }).from(feedback).where(eq(feedback.status, "new")).get()),
    daily: [...byDay.values()],
    toolErrors: toolErrors.map((e) => ({ tool: e.tool ?? "不明", code: e.code ?? "不明", count: e.n })),
  };
}

export type RecordFilter = {
  outcome?: "shared" | "not_shared" | "rejected";
  reason?: string;
  client?: string;
  q?: string;
  before?: string;
  limit?: number;
};

const PREVIEW_LENGTH = 40;

export async function listRecords(ctx: Ctx, f: RecordFilter) {
  const conds = [];
  if (f.outcome) conds.push(eq(analysisRecords.outcome, f.outcome));
  if (f.reason) conds.push(contains(analysisRecords.reason, f.reason));
  if (f.client) conds.push(eq(analysisRecords.clientName, f.client));
  if (f.q) conds.push(contains(analysisRecords.body, f.q));
  if (f.before) conds.push(lt(analysisRecords.createdAt, f.before));
  const limit = Math.min(f.limit ?? 50, 100);
  const rows = ctx.db
    .select()
    .from(analysisRecords)
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(analysisRecords.createdAt), desc(analysisRecords.id))
    .limit(limit + 1)
    .all();
  const page = rows.slice(0, limit);
  const clients = ctx.db.selectDistinct({ name: analysisRecords.clientName }).from(analysisRecords).all().map((r) => r.name);
  return {
    records: await Promise.all(
      page.map(async (r) => ({
        recordId: r.id,
        createdAt: r.createdAt,
        author: await pseudonym(ctx, r.ownerId),
        clientName: r.clientName,
        classification: r.classification,
        sensitivity: r.sensitivity,
        outcome: r.outcome,
        reason: r.reason,
        recipients: r.recipients,
        preview: r.body === null ? null : r.body.length > PREVIEW_LENGTH ? `${r.body.slice(0, PREVIEW_LENGTH)}…` : r.body,
      })),
    ),
    nextBefore: rows.length > limit ? page.at(-1)!.createdAt : null,
    clients,
  };
}

/** 1件の本文の全体を開く。開いたことを監査に残す */
export async function getRecord(ctx: Ctx, adminPersonId: string, recordId: string) {
  const r = ctx.db.select().from(analysisRecords).where(eq(analysisRecords.id, recordId)).get();
  if (!r) throw notFound("記録");
  const outcome = r.contextId
    ? ctx.db
        .select({ status: deliveries.status, n: sql<number>`count(*)` })
        .from(deliveries)
        .where(eq(deliveries.contextId, r.contextId))
        .groupBy(deliveries.status)
        .all()
    : [];
  audit(ctx, { actorId: adminPersonId, action: "admin.record.view", target: recordId });
  return {
    recordId: r.id,
    contextId: r.contextId,
    createdAt: r.createdAt,
    author: await pseudonym(ctx, r.ownerId),
    clientName: r.clientName,
    classification: r.classification,
    sensitivity: r.sensitivity,
    outcome: r.outcome,
    reason: r.reason,
    recipients: r.recipients,
    body: r.body,
    deliveries: Object.fromEntries(outcome.map((o) => [o.status, o.n])),
  };
}

/** 仮名を外して、誰の記録かを出す。理由を必ず書かせ、監査に残す */
export function revealAuthor(ctx: Ctx, adminPersonId: string, recordId: string, reason: string) {
  const r = ctx.db.select({ ownerId: analysisRecords.ownerId }).from(analysisRecords).where(eq(analysisRecords.id, recordId)).get();
  if (!r) throw notFound("記録");
  const p = ctx.db.select({ displayName: persons.displayName, handle: persons.handle }).from(persons).where(eq(persons.id, r.ownerId)).get();
  audit(ctx, { actorId: adminPersonId, action: "admin.record.reveal", target: recordId, reason: reason.slice(0, 200) });
  return { personId: r.ownerId, displayName: p?.displayName ?? "（削除されたユーザー）", handle: p?.handle ?? null };
}

export type FeedbackFilter = { status?: FeedbackStatus; kind?: FeedbackKind; before?: string; limit?: number };

export async function listFeedback(ctx: Ctx, f: FeedbackFilter) {
  const conds = [];
  if (f.status) conds.push(eq(feedback.status, f.status));
  if (f.kind) conds.push(eq(feedback.kind, f.kind));
  if (f.before) conds.push(lt(feedback.createdAt, f.before));
  const limit = Math.min(f.limit ?? 50, 100);
  const rows = ctx.db
    .select()
    .from(feedback)
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(feedback.createdAt), desc(feedback.id))
    .limit(limit + 1)
    .all();
  const page = rows.slice(0, limit);
  return {
    feedback: await Promise.all(
      page.map(async (r) => ({
        feedbackId: r.id,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
        author: await pseudonym(ctx, r.personId),
        kind: r.kind,
        kindLabel: FEEDBACK_KIND_LABELS[r.kind],
        text: r.body,
        contextId: r.contextId,
        toolName: r.toolName,
        errorCode: r.errorCode,
        clientName: r.clientName,
        version: r.version,
        status: r.status,
        statusLabel: FEEDBACK_STATUS_LABELS[r.status],
        adminNote: r.adminNote,
        /** 関係する近況の分析用の記録（本人が「改善に協力する」をオンにしていれば） */
        recordId: r.contextId
          ? (ctx.db.select({ id: analysisRecords.id }).from(analysisRecords).where(eq(analysisRecords.contextId, r.contextId)).get()?.id ?? null)
          : null,
      })),
    ),
    nextBefore: rows.length > limit ? page.at(-1)!.createdAt : null,
  };
}

export function updateFeedback(ctx: Ctx, adminPersonId: string, feedbackId: string, input: { status?: FeedbackStatus; adminNote?: string }) {
  const r = ctx.db.select().from(feedback).where(eq(feedback.id, feedbackId)).get();
  if (!r) throw notFound("改善要求");
  const now = ctx.now.toISOString();
  const status = input.status ?? r.status;
  const resolved = status === "done" || status === "wontfix";
  ctx.db
    .update(feedback)
    .set({
      status,
      adminNote: input.adminNote !== undefined ? input.adminNote.trim() || null : r.adminNote,
      updatedAt: now,
      resolvedAt: resolved ? (r.resolvedAt ?? now) : null,
    })
    .where(eq(feedback.id, feedbackId))
    .run();
  audit(ctx, { actorId: adminPersonId, action: "admin.feedback.update", target: feedbackId, reason: status });
  return { feedbackId, status, statusLabel: FEEDBACK_STATUS_LABELS[status] };
}

/** 部分一致。入力の % と _ はそのままの文字として探す */
function contains(col: SQLiteColumn, s: string) {
  return sql`${col} LIKE ${`%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`} ESCAPE '\\'`;
}
