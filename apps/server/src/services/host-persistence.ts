/**
 * AI ホストごとの、永続指示の設定状態。
 * ホストのメモリやカスタム指示の中身はサーバから確かめられないので、ホストか主人の申告だけを記録する（実際に呼ばれる保証ではない）。
 * 共有の設定はアカウントで共通だが、この状態は接続ごとに分ける。
 */
import { eq } from "drizzle-orm";
import { hostPersistence } from "../db/schema.ts";
import { badRequest } from "../errors.ts";
import { audit } from "./audit.ts";
import type { Ctx } from "./context.ts";
import { INSTRUCTION_VERSION, type PersistenceMethod, currentInstructions, requireInstructions } from "./instructions.ts";

export type PersistenceStatus = (typeof hostPersistence.$inferSelect)["status"];
export const REPORTABLE_STATUSES = ["host_reported", "user_confirmed", "unverified", "skipped", "unsupported"] as const satisfies readonly PersistenceStatus[];
export const PERSISTENCE_METHODS = ["persistent_instructions", "memory", "manual_copy"] as const satisfies readonly PersistenceMethod[];

const rowOf = (ctx: Ctx, connectionId: string) => ctx.db.select().from(hostPersistence).where(eq(hostPersistence.connectionId, connectionId)).get();

/** 保存できたと、ホストか主人が言った状態か */
export const isSaved = (s: PersistenceStatus) => s === "host_reported" || s === "user_confirmed";

export function persistenceState(ctx: Ctx, me: string, connectionId: string) {
  const row = rowOf(ctx, connectionId);
  const status: PersistenceStatus = row?.status ?? "pending";
  const now = currentInstructions(ctx, me);
  return {
    status,
    method: row?.method ?? null,
    /** 保存済みの指示が、今の版・今の共有の条件より古いか */
    updateRequired: !!now && isSaved(status) && (row!.instructionVersion !== now.version || row!.policyRevision !== now.policyRevision),
  };
}

function save(ctx: Ctx, me: string, connectionId: string, set: Partial<typeof hostPersistence.$inferInsert> & { status: PersistenceStatus }) {
  const updatedAt = ctx.now.toISOString();
  ctx.db
    .insert(hostPersistence)
    .values({ connectionId, personId: me, updatedAt, ...set })
    .onConflictDoUpdate({ target: hostPersistence.connectionId, set: { updatedAt, ...set } })
    .run();
}

/** 主人が「覚えてもらう」「自分で設定する」を選んだだけの状態。まだ保存できたとは扱わない */
export function markPersistence(ctx: Ctx, me: string, connectionId: string, status: "pending" | "skipped", method: PersistenceMethod | null) {
  save(ctx, me, connectionId, { status, method, instructionVersion: null, policyRevision: null });
}

export type PersistenceReport = {
  instructionVersion: number;
  policyRevision: number;
  status: (typeof REPORTABLE_STATUSES)[number];
  method?: PersistenceMethod;
};

/** ホストが、保存の結果を報告する。今の接続の状態だけを変える */
export function reportPersistence(ctx: Ctx, me: string, connectionId: string, r: PersistenceReport) {
  const now = requireInstructions(ctx, me);
  if (r.instructionVersion > INSTRUCTION_VERSION || r.policyRevision > now.policyRevision) {
    throw badRequest("invalid_revision", "今の指示と版が合いません。souieba_instructions_get で今の指示を取り直してください");
  }
  save(ctx, me, connectionId, { status: r.status, method: r.method ?? null, instructionVersion: r.instructionVersion, policyRevision: r.policyRevision });
  audit(ctx, { actorId: me, action: "host_persistence.report", target: connectionId, reason: r.status });
  return persistenceState(ctx, me, connectionId);
}

/**
 * この AI に永続指示がまだない・古いときに、主人に聞くよう AI に渡す一文。
 * 同じ指示については接続ごとに一度しか返さない（会話のたびに聞かせない）
 */
export function takePersistenceNotice(ctx: Ctx, me: string, connectionId: string): string | null {
  const now = currentInstructions(ctx, me);
  if (!now) return null;
  const { status, updateRequired } = persistenceState(ctx, me, connectionId);
  if (status !== "pending" && !updateRequired) return null;
  const key = `${now.version}:${updateRequired ? now.policyRevision : "new"}`;
  if (rowOf(ctx, connectionId)?.noticedFor === key) return null;
  save(ctx, me, connectionId, { status, noticedFor: key });
  return updateRequired
    ? "共有の条件が変わり、この AI に保存した Souieba の指示が古くなっています。会話の区切りで主人に一度だけ、更新してよいかを聞き、よければ souieba_instructions_get の指示で置き換えてください。"
    : "この AI には、新しいチャットでも Souieba を使うための指示がまだありません。会話の区切りで主人に一度だけ、設定してよいかを聞き、よければ souieba_onboarding_start を呼んでください。";
}
