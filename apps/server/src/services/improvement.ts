/**
 * 改善のための記録（本人の側）。
 *  - 「改善に協力する」がオンの人が近況を作ると、共有の判断・理由・届けた人数を分析用の記録に1件残す。本文は、誰かに届けた近況だけに残す
 *  - 新しく登録した人はオフで始まる。前からの利用者の設定は変えない
 *  - オフにしたら、それ以降は残さない（オフの前に残した分は保持期間で消える。本人は今すぐ消すこともできる）
 *  - 改善要求は、本人が AI に頼んで送ったもの。「改善に協力する」の設定とは関係なく受け付ける
 * 管理者の側（一覧・閲覧）は admin.ts。
 */
import { and, desc, eq, gt, sql } from "drizzle-orm";
import { agentConnections, analysisRecords, feedback, oauthClients, persons, sharedContexts } from "../db/schema.ts";
import { newId } from "../lib/crypto.ts";
import { DAY_MS } from "../lib/time.ts";
import { badRequest, tooManyRequests } from "../errors.ts";
import { audit } from "./audit.ts";
import type { Ctx, Principal } from "./context.ts";
import { removeInvisible, scanSecrets } from "./scanner.ts";

/** 分析用の記録を残す日数 */
export const ANALYSIS_RETENTION_DAYS = 90;
/** 対応済み・見送りにした改善要求を残す日数 */
export const FEEDBACK_RETENTION_DAYS = 180;
export const FEEDBACK_MAX_LENGTH = 2000;
/** 1人が1日に送れる改善要求の数 */
const MAX_FEEDBACK_PER_DAY = 20;

export const FEEDBACK_KINDS = ["bug", "request", "confusing", "other"] as const;
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];
export const FEEDBACK_KIND_LABELS: Record<FeedbackKind, string> = { bug: "不具合", request: "要望", confusing: "分かりにくい", other: "その他" };
export const FEEDBACK_STATUSES = ["new", "in_progress", "done", "wontfix"] as const;
export type FeedbackStatus = (typeof FEEDBACK_STATUSES)[number];
export const FEEDBACK_STATUS_LABELS: Record<FeedbackStatus, string> = { new: "新規", in_progress: "対応中", done: "対応済み", wontfix: "見送り" };

/** AI ホストの名前（OAuth クライアント名）。Web からの操作は "Web" */
export function clientNameOf(ctx: Ctx, connectionId: string | null): string {
  if (!connectionId) return "Web";
  const r = ctx.db
    .select({ name: oauthClients.name })
    .from(agentConnections)
    .leftJoin(oauthClients, eq(oauthClients.id, agentConnections.clientId))
    .where(eq(agentConnections.id, connectionId))
    .get();
  return r?.name ?? "不明な AI ホスト";
}

export function improvementOptIn(ctx: Ctx, personId: string): boolean {
  return ctx.db.select({ on: persons.improvementOptIn }).from(persons).where(eq(persons.id, personId)).get()?.on ?? false;
}

/** 「改善に協力する」の状態と、残っている記録の数（切り替えは persons.ts の updateProfile） */
export function improvementStatus(ctx: Ctx, personId: string) {
  const records = ctx.db.select({ n: sql<number>`count(*)` }).from(analysisRecords).where(eq(analysisRecords.ownerId, personId)).get()?.n ?? 0;
  return { optIn: improvementOptIn(ctx, personId), records, retentionDays: ANALYSIS_RETENTION_DAYS };
}

/** 本人の分析用の記録をすべて消す（「これまで送った分も消す」） */
export function deleteMyRecords(ctx: Ctx, personId: string) {
  const n = ctx.db.select({ n: sql<number>`count(*)` }).from(analysisRecords).where(eq(analysisRecords.ownerId, personId)).get()?.n ?? 0;
  ctx.db.delete(analysisRecords).where(eq(analysisRecords.ownerId, personId)).run();
  audit(ctx, { actorId: personId, action: "improvement.delete_records", target: personId, reason: `records=${n}` });
  return { deleted: n };
}

export type RecordInput = {
  contextId: string | null;
  body: string | null;
  classification: string;
  sensitivity: "normal" | "sensitive";
  outcome: "shared" | "not_shared" | "rejected";
  reason: string | null;
  recipients: number;
};

/** 近況を作ったとき（断ったときも）に呼ぶ。本人の「改善に協力する」がオフなら何もしない */
export function recordContext(ctx: Ctx, p: Principal, input: RecordInput) {
  if (!improvementOptIn(ctx, p.personId)) return;
  ctx.db
    .insert(analysisRecords)
    .values({
      id: newId("anr"),
      contextId: input.contextId,
      ownerId: p.personId,
      clientName: clientNameOf(ctx, p.connectionId),
      body: input.body,
      classification: input.classification,
      sensitivity: input.sensitivity,
      outcome: input.outcome,
      reason: input.reason,
      recipients: input.recipients,
      createdAt: ctx.now.toISOString(),
    })
    .run();
}

/** 近況を撤回したら、その記録も消す */
export function deleteRecordOfContext(ctx: Ctx, contextId: string) {
  ctx.db.delete(analysisRecords).where(eq(analysisRecords.contextId, contextId)).run();
}

/** アカウントの削除で、本人の記録と改善要求をすべて消す */
export function deleteImprovementDataOf(ctx: Ctx, personId: string) {
  ctx.db.delete(analysisRecords).where(eq(analysisRecords.ownerId, personId)).run();
  ctx.db.delete(feedback).where(eq(feedback.personId, personId)).run();
}

export type FeedbackInput = { kind: FeedbackKind; text: string; contextId?: string; toolName?: string; errorCode?: string };

/** 改善要求を受け付ける。本文は秘密情報らしき文字列を伏せてから残す */
export function sendFeedback(ctx: Ctx, p: Principal, input: FeedbackInput, version: string) {
  // 見えない文字を除いてから伏せる（ゼロ幅文字を挟んだ秘密情報も、検出したとおりに伏せられるように）
  const text = removeInvisible(input.text.normalize("NFKC")).trim();
  if (text.length < 4) throw badRequest("too_short", "改善要求の本文が短すぎます。何が起きたか、どうしてほしいかを書いてください");
  if (text.length > FEEDBACK_MAX_LENGTH) throw badRequest("too_long", `改善要求の本文は ${FEEDBACK_MAX_LENGTH} 文字までです`);
  const since = new Date(ctx.now.getTime() - DAY_MS).toISOString();
  const recent = ctx.db
    .select({ n: sql<number>`count(*)` })
    .from(feedback)
    .where(and(eq(feedback.personId, p.personId), gt(feedback.createdAt, since)))
    .get()?.n ?? 0;
  if (recent >= MAX_FEEDBACK_PER_DAY) throw tooManyRequests(`改善要求は1日に ${MAX_FEEDBACK_PER_DAY} 件までです`);
  // 関係する近況は、本人が送ったものだけを結びつける（他人の近況の記録を管理画面で辿れないように）
  const contextId =
    input.contextId &&
    ctx.db
      .select({ id: sharedContexts.id })
      .from(sharedContexts)
      .where(and(eq(sharedContexts.id, input.contextId), eq(sharedContexts.ownerId, p.personId)))
      .get()
      ? input.contextId
      : null;
  const id = newId("fbk");
  const now = ctx.now.toISOString();
  ctx.db
    .insert(feedback)
    .values({
      id,
      personId: p.personId,
      kind: input.kind,
      body: redactSecrets(text),
      contextId,
      toolName: input.toolName ?? null,
      errorCode: input.errorCode ?? null,
      clientName: clientNameOf(ctx, p.connectionId),
      version,
      status: "new",
      createdAt: now,
      updatedAt: now,
    })
    .run();
  audit(ctx, { actorId: p.personId, action: "feedback.send", target: id, reason: input.kind });
  return { feedbackId: id, status: "new" as const };
}

/** 本人が送った改善要求と、その状態（新しい順） */
export function listMyFeedback(ctx: Ctx, personId: string, limit = 20) {
  return ctx.db
    .select({
      feedbackId: feedback.id,
      kind: feedback.kind,
      text: feedback.body,
      status: feedback.status,
      createdAt: feedback.createdAt,
      resolvedAt: feedback.resolvedAt,
    })
    .from(feedback)
    .where(eq(feedback.personId, personId))
    .orderBy(desc(feedback.createdAt))
    .limit(limit)
    .all()
    .map((f) => ({ ...f, kindLabel: FEEDBACK_KIND_LABELS[f.kind], statusLabel: FEEDBACK_STATUS_LABELS[f.status] }));
}

/**
 * 改善要求の本文から、秘密情報・個人情報らしき文字列を伏せる（近況と同じ scanner.ts の規則を使う）。
 * 呼び出し側で NFKC に正規化してから渡すので、見つかった文字列はそのまま置き換えられる
 */
export function redactSecrets(text: string): string {
  // 長いものから置き換え、短い一致が長い一致の一部を先に壊さないようにする
  const matches = [...new Set(scanSecrets(text).map((f) => f.match))].sort((a, b) => b.length - a.length);
  return matches.reduce((t, m) => t.split(m).join("[伏せました]"), text);
}
