/**
 * 設定画面（MCP Apps と Web）とエージェントからの設定変更。
 * 共有範囲を広げる変更と接続の承認は、scope だけでは実行できない。確認待ち（pending_actions）を作り、
 * 本人が Web（Passkey でログイン）で差分を見て確定したときだけ適用する（AI ホストの中の設定画面からは確定できない）。
 * 停止・宛先の解除など狭める変更はすぐ適用する。
 */
import { and, desc, eq, gt, inArray } from "drizzle-orm";
import { pendingActions, sharedContexts } from "../db/schema.ts";
import { newId } from "../lib/crypto.ts";
import { DAY_MS, isoAfter } from "../lib/time.ts";
import { ApiError, badRequest, conflict, gone, notFound } from "../errors.ts";
import { audit } from "./audit.ts";
import { listConnections, respondConnection } from "./connections.ts";
import type { Ctx } from "./context.ts";
import { listMyGroups } from "./groups.ts";
import { displayNames } from "./persons.ts";
import {
  type Scope,
  type SettingsDiff,
  clearThreadSettings,
  currentRulesFor,
  diffSettings,
  readSettings,
  requireScope,
  resolveRecipients,
  writeSettings,
} from "./policy.ts";
import { CLASSIFICATION_LABELS, type ShareRules, ShareRulesSchema, normalizeRules } from "./policy-types.ts";
import { listBindings, listProjects } from "./projects.ts";

const PENDING_TTL_MS = DAY_MS;
const MAX_PENDING = 20;

export type PendingKind = "settings.save" | "connection.accept";

/** projectRevision: 会話の設定を消して Project の設定に戻すとき、確認した時点の Project の revision */
type SettingsPayload = { scope: Scope; rules: ShareRules | null; baseRevision: number; projectRevision?: number };
type ConnectionPayload = { personId: string };

/** 設定画面に出す、ある範囲の設定とその結果（実際に届く人・除外した人・共有できる内容） */
export function describeScope(ctx: Ctx, me: string, scope: Scope) {
  requireScope(ctx, me, scope);
  const stored = readSettings(ctx, scope);
  const effective = scope.type === "thread" && !stored.saved ? currentRulesFor(ctx, me, scope).rules : stored.rules;
  const res = resolveRecipients(ctx, me, effective);
  const names = displayNames(ctx, [...res.recipients.keys(), ...res.excluded]);
  return {
    scope,
    saved: stored.saved,
    revision: stored.revision,
    rules: stored.rules,
    /** スレッドに設定がないとき、代わりに適用されている Project の設定 */
    inheritedFromProject: scope.type === "thread" && !stored.saved,
    effective: {
      enabled: effective.enabled,
      recipients: [...res.recipients].map(([personId, via]) => ({ personId, displayName: names.get(personId) ?? "（不明）", via })),
      excluded: [...res.excluded].map((personId) => ({ personId, displayName: names.get(personId) ?? "（不明）" })),
      unreachable: res.unreachable,
      contents: effective.classifications.map((c) => ({ classification: c, label: CLASSIFICATION_LABELS[c] })),
      allowSensitive: effective.allowSensitive,
    },
  };
}

/** 設定画面の全体（Project・スレッド・友だち・グループ・確認待ち） */
export function settingsSnapshot(ctx: Ctx, me: string) {
  const projects = listProjects(ctx, me).map((p) => ({ ...p, settings: describeScope(ctx, me, { type: "project", id: p.projectId }) }));
  const threads = listBindings(ctx, me).map((b) => ({ ...b, settings: describeScope(ctx, me, { type: "thread", id: b.bindingId }) }));
  return {
    projects,
    threads,
    connections: listConnections(ctx, me),
    groups: listMyGroups(ctx, me),
    pending: listPending(ctx, me),
    classifications: Object.entries(CLASSIFICATION_LABELS).map(([classification, label]) => ({ classification, label })),
  };
}

function describeDiff(ctx: Ctx, d: SettingsDiff) {
  const names = displayNames(ctx, [...d.addedRecipients, ...d.removedRecipients]);
  return {
    expands: d.expands,
    enabling: d.enabling,
    allowingSensitive: d.allowingSensitive,
    addedRecipients: d.addedRecipients.map((id) => ({ personId: id, displayName: names.get(id) ?? "（不明）" })),
    removedRecipients: d.removedRecipients.map((id) => ({ personId: id, displayName: names.get(id) ?? "（不明）" })),
    addedTargets: d.addedTargets,
    addedContents: d.addedClassifications.map((c) => CLASSIFICATION_LABELS[c]),
  };
}

function parseRules(input: unknown): ShareRules {
  const r = ShareRulesSchema.safeParse(input);
  if (!r.success) throw badRequest("invalid_settings", "共有設定の形が不正です", { issues: r.error.issues.map((i) => i.path.join(".")) });
  return normalizeRules(r.data);
}

function summarizeSettings(ctx: Ctx, me: string, p: SettingsPayload, diff: ReturnType<typeof describeDiff>): string {
  const scopeName =
    p.scope.type === "project"
      ? (listProjects(ctx, me).find((x) => x.projectId === p.scope.id)?.name ?? "プロジェクト")
      : (listBindings(ctx, me).find((x) => x.bindingId === p.scope.id)?.label ?? "会話");
  const parts: string[] = [];
  if (diff.enabling) parts.push("自動共有をオン");
  if (diff.addedRecipients.length) parts.push(`届く人を追加: ${diff.addedRecipients.map((r) => r.displayName).join("、")}`);
  if (diff.addedContents.length) parts.push(`内容を追加: ${diff.addedContents.join("、")}`);
  if (diff.allowingSensitive) parts.push("機微な近況も共有");
  return `「${scopeName}」の共有設定: ${parts.join(" / ") || "宛先の追加"}`;
}

function createPending(ctx: Ctx, me: string, kind: PendingKind, payload: unknown, summary: string) {
  const open = ctx.db
    .select({ id: pendingActions.id })
    .from(pendingActions)
    .where(and(eq(pendingActions.personId, me), eq(pendingActions.status, "pending"), gt(pendingActions.expiresAt, ctx.now.toISOString())))
    .all();
  if (open.length >= MAX_PENDING) throw badRequest("limit_reached", "確認待ちが多すぎます。Souieba の「共有の設定」で確定するか取り消してください");
  const id = newId("pnd");
  ctx.db
    .insert(pendingActions)
    .values({
      id,
      personId: me,
      kind,
      payload: JSON.stringify(payload),
      summary,
      status: "pending",
      createdAt: ctx.now.toISOString(),
      expiresAt: isoAfter(ctx.now, PENDING_TTL_MS),
    })
    .run();
  audit(ctx, { actorId: me, action: `pending.create`, target: id, decision: "info", reason: kind });
  return id;
}

/** 保存したらどう変わるか（範囲の確認・変更前後のルール・差分）。保存と、保存前の差分表示で同じものを使う */
export function computeChange(ctx: Ctx, me: string, scope: Scope, rulesInput: unknown | null) {
  const { projectId } = requireScope(ctx, me, scope);
  if (rulesInput === null && scope.type !== "thread") throw badRequest("invalid_settings", "Project の設定は消せません。自動共有をオフにしてください");
  const before = currentRulesFor(ctx, me, scope).rules;
  let after: ShareRules;
  let projectRevision: number | undefined;
  if (rulesInput === null) {
    const project = readSettings(ctx, { type: "project", id: projectId });
    after = project.rules;
    projectRevision = project.revision;
  } else {
    after = parseRules(rulesInput);
  }
  return { before, after, projectRevision, diff: describeDiff(ctx, diffSettings(ctx, me, before, after)) };
}

const revisionConflict = () => conflict("revision_conflict", "設定が他の画面で変更されました。最新の設定を読み込んでからやり直してください");

export type SaveResult =
  | { applied: true; revision: number; diff: ReturnType<typeof describeDiff> }
  | { applied: false; pendingId: string; summary: string; diff: ReturnType<typeof describeDiff> };

/**
 * 設定を保存する。広げる変更、または forcePending（エージェントからの提案）なら確認待ちにする。
 * rules が null ならスレッドの設定を消して Project の設定に戻す
 */
export function saveSettings(ctx: Ctx, me: string, scope: Scope, rulesInput: unknown | null, baseRevision: number, forcePending: boolean): SaveResult {
  const { after, diff, projectRevision } = computeChange(ctx, me, scope, rulesInput);
  const payload: SettingsPayload = { scope, rules: rulesInput === null ? null : after, baseRevision, projectRevision };
  if (diff.expands || forcePending) {
    // 確定するときに同じ revision であることを確かめる（確認した差分と、適用する差分を揃える）
    if (readSettings(ctx, scope).revision !== baseRevision) throw revisionConflict();
    const summary = summarizeSettings(ctx, me, payload, diff);
    const pendingId = createPending(ctx, me, "settings.save", payload, summary);
    return { applied: false, pendingId, summary, diff };
  }
  return { applied: true, revision: applySettings(ctx, me, payload), diff };
}

function applySettings(ctx: Ctx, me: string, p: SettingsPayload, appliedPendingId?: string): number {
  let revision: number;
  if (p.rules === null) {
    if (readSettings(ctx, p.scope).revision !== p.baseRevision) throw revisionConflict();
    // 確認したあとに Project の設定が変わっていたら、確認した内容と引き継ぐ内容がずれる
    if (p.projectRevision !== undefined) {
      const { projectId } = requireScope(ctx, me, p.scope);
      if (readSettings(ctx, { type: "project", id: projectId }).revision !== p.projectRevision) throw revisionConflict();
    }
    clearThreadSettings(ctx, me, p.scope.id);
    revision = 0;
  } else {
    revision = writeSettings(ctx, me, p.scope, p.rules, p.baseRevision);
  }
  supersedePending(ctx, me, p.scope, appliedPendingId);
  return revision;
}

/**
 * 設定が変わったら、同じ範囲の残りの確認待ちは取り消す。確認した差分と、今の設定に適用する差分がずれるため
 * （会話の設定を消すと revision が 0 に戻り、古い確認待ちの revision と一致してしまうことも防ぐ）
 */
function supersedePending(ctx: Ctx, me: string, scope: Scope, except?: string) {
  const open = ctx.db
    .select({ id: pendingActions.id, payload: pendingActions.payload })
    .from(pendingActions)
    .where(and(eq(pendingActions.personId, me), eq(pendingActions.status, "pending"), eq(pendingActions.kind, "settings.save")))
    .all()
    .filter((r) => r.id !== except)
    .filter((r) => {
      const p = JSON.parse(r.payload) as SettingsPayload;
      return p.scope.type === scope.type && p.scope.id === scope.id;
    });
  for (const r of open) {
    ctx.db.update(pendingActions).set({ status: "cancelled", decidedAt: ctx.now.toISOString() }).where(eq(pendingActions.id, r.id)).run();
  }
}

/** 接続の承認（範囲を広げる操作）をエージェントから頼まれたとき。確認待ちにする */
export function proposeConnectionAccept(ctx: Ctx, me: string, personId: string) {
  const c = listConnections(ctx, me).find((x) => x.personId === personId && x.status === "pending" && x.direction === "incoming");
  if (!c) throw notFound("承認待ちの申し込み");
  const summary = `${c.displayName}さんからの接続の申し込みを承認`;
  return { pendingId: createPending(ctx, me, "connection.accept", { personId } satisfies ConnectionPayload, summary), summary };
}

export function listPending(ctx: Ctx, me: string) {
  return ctx.db
    .select({ pendingId: pendingActions.id, kind: pendingActions.kind, summary: pendingActions.summary, createdAt: pendingActions.createdAt, expiresAt: pendingActions.expiresAt })
    .from(pendingActions)
    .where(and(eq(pendingActions.personId, me), eq(pendingActions.status, "pending")))
    .orderBy(desc(pendingActions.createdAt))
    .all()
    .filter((p) => p.expiresAt > ctx.now.toISOString());
}

/** 確認待ちを確定・取り消す。確定は Passkey でログインした Web からだけ（呼び出し側で確かめる） */
export function decidePending(ctx: Ctx, me: string, pendingId: string, decision: "apply" | "cancel") {
  const row = ctx.db
    .select()
    .from(pendingActions)
    .where(and(eq(pendingActions.id, pendingId), eq(pendingActions.personId, me)))
    .get();
  if (!row) throw notFound("確認待ちの操作");
  if (row.status !== "pending") throw conflict("already_decided", "この操作はもう確定または取り消されています");
  if (row.expiresAt <= ctx.now.toISOString()) {
    ctx.db.update(pendingActions).set({ status: "expired", decidedAt: ctx.now.toISOString() }).where(eq(pendingActions.id, pendingId)).run();
    throw gone("expired", "確認の期限が切れました。もう一度設定してください");
  }
  const decide = () => ctx.db.transaction(() => {
    let result: unknown = null;
    if (decision === "apply") {
      if (row.kind === "settings.save") result = { revision: applySettings(ctx, me, JSON.parse(row.payload) as SettingsPayload, pendingId) };
      else if (row.kind === "connection.accept") result = respondConnection(ctx, me, (JSON.parse(row.payload) as ConnectionPayload).personId, "accept");
      else throw badRequest("unknown_kind", "不明な操作です");
    }
    ctx.db
      .update(pendingActions)
      .set({ status: decision === "apply" ? "applied" : "cancelled", decidedAt: ctx.now.toISOString() })
      .where(eq(pendingActions.id, pendingId))
      .run();
    audit(ctx, { actorId: me, action: `pending.${decision}`, target: pendingId, reason: row.kind });
    return { pendingId, decision, result };
  });
  try {
    return decide();
  } catch (e) {
    // 適用できなくなった（設定が変わった・相手がいなくなった・申し込みが消えた）確認待ちは、もう確定できないので取り消しにする。
    // それ以外の失敗（一時的なもの）では残し、やり直せるようにする
    if (decision === "apply" && e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 429) {
      ctx.db.update(pendingActions).set({ status: "cancelled", decidedAt: ctx.now.toISOString() }).where(eq(pendingActions.id, pendingId)).run();
    }
    throw e;
  }
}

/** 自分が送った近況の履歴（本文つき。本人だけが見られる） */
export function contextHistory(ctx: Ctx, me: string, limit = 50) {
  const rows = ctx.db
    .select()
    .from(sharedContexts)
    .where(and(eq(sharedContexts.ownerId, me), inArray(sharedContexts.status, ["active", "held", "revoked"])))
    .orderBy(desc(sharedContexts.createdAt))
    .limit(Math.min(Math.max(limit, 1), 100))
    .all();
  return rows.map((r) => ({
    contextId: r.id,
    projectId: r.projectId,
    bindingId: r.bindingId,
    text: r.body,
    classification: r.classification,
    sensitivity: r.sensitivity,
    status: r.status,
    createdAt: r.createdAt,
    expiresAt: r.expiresAt,
  }));
}
