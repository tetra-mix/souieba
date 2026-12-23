/**
 * 設定画面（MCP Apps と Web）とエージェントからの設定変更。
 * 共有範囲を広げる変更も狭める変更も、すぐ適用する（設計書 0.9 で確認待ちをやめた。主人が AI に頼んだ設定は、そのまま効く）。
 */
import { and, desc, eq, inArray } from "drizzle-orm";
import { sharedContexts } from "../db/schema.ts";
import { badRequest, conflict } from "../errors.ts";
import { audit } from "./audit.ts";
import { listConnections } from "./connections.ts";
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
import { CLASSIFICATION_LABELS, DOMAIN_LABELS, type ShareRules, ShareRulesSchema, normalizeRules, toRuntimePolicy } from "./policy-types.ts";
import { defaultProject, listBindings, listProjects } from "./projects.ts";
import { scanSecrets } from "./scanner.ts";

/** projectRevision: 会話の設定を消して Project の設定に戻すとき、差分を計算した時点の Project の revision */
type SettingsPayload = { scope: Scope; rules: ShareRules | null; baseRevision: number; projectRevision?: number };

/** 設定画面に出す、ある範囲の設定とその結果（実際に届く人・除外した人・共有できる内容） */
export function describeScope(ctx: Ctx, me: string, scope: Scope) {
  const { projectId } = requireScope(ctx, me, scope);
  const stored = readSettings(ctx, scope);
  const inherited = scope.type === "thread" && !stored.saved ? readSettings(ctx, { type: "project", id: projectId }) : stored;
  const effective = inherited.rules;
  const res = resolveRecipients(ctx, me, effective);
  const names = displayNames(ctx, [...res.recipients.keys(), ...res.excluded]);
  return {
    scope,
    saved: stored.saved,
    revision: stored.revision,
    rules: stored.rules,
    /** 近況を選ぶ AI に渡す、今の共有の条件。revision を souieba_context_create の policyRevision に渡す */
    policy: toRuntimePolicy(effective, inherited.policyRevision),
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

/** 設定画面の全体（Project・スレッド・友だち・グループ） */
export function settingsSnapshot(ctx: Ctx, me: string) {
  const projects = listProjects(ctx, me).map((p) => ({ ...p, settings: describeScope(ctx, me, { type: "project", id: p.projectId }) }));
  // プロジェクトごとの紐づけ（新しい会話から送るためのもの）は、会話として出さない
  const threads = listBindings(ctx, me)
    .filter((b) => !b.perProject)
    .map(({ perProject: _, ...b }) => ({ ...b, settings: describeScope(ctx, me, { type: "thread", id: b.bindingId }) }));
  return {
    projects,
    /** 送り先を指定しない近況の届け先 */
    defaultProjectId: defaultProject(ctx, me)?.projectId ?? null,
    threads,
    connections: listConnections(ctx, me),
    groups: listMyGroups(ctx, me),
    classifications: Object.entries(CLASSIFICATION_LABELS).map(([classification, label]) => ({ classification, label })),
    domains: Object.entries(DOMAIN_LABELS).map(([domain, label]) => ({ domain, label })),
  };
}

function describeDiff(ctx: Ctx, d: SettingsDiff) {
  const names = displayNames(ctx, [...d.addedRecipients, ...d.removedRecipients]);
  return {
    expands: d.expands,
    enabling: d.enabling,
    allowingSensitive: d.allowingSensitive,
    relaxingExclusions: d.relaxingExclusions,
    addedRecipients: d.addedRecipients.map((id) => ({ personId: id, displayName: names.get(id) ?? "（不明）" })),
    removedRecipients: d.removedRecipients.map((id) => ({ personId: id, displayName: names.get(id) ?? "（不明）" })),
    addedTargets: d.addedTargets,
    addedContents: d.addedClassifications.map((c) => CLASSIFICATION_LABELS[c]),
  };
}

/** before は今の設定。除外の項目を省いた保存では、今の値を残す（黙って除外を消さない） */
function parseRules(input: unknown, before: ShareRules): ShareRules {
  const r = ShareRulesSchema.safeParse(input);
  if (!r.success) throw badRequest("invalid_settings", "共有設定の形が不正です", { issues: r.error.issues.map((i) => i.path.join(".")) });
  // 除外条件は AI ホストの永続指示に入るので、秘密情報を書かせない
  if (r.data.customExclusions?.some((x) => scanSecrets(x).length > 0)) {
    throw badRequest("invalid_settings", "除外条件に、秘密情報や個人情報らしき文字列が含まれています。具体的な値は書かず、種類で書いてください");
  }
  return normalizeRules({
    ...r.data,
    deniedDomains: r.data.deniedDomains ?? before.deniedDomains,
    customExclusions: r.data.customExclusions ?? before.customExclusions,
    publicResultsOnly: r.data.publicResultsOnly ?? before.publicResultsOnly,
  });
}

function summarizeSettings(ctx: Ctx, me: string, p: SettingsPayload, diff: ReturnType<typeof describeDiff>): string {
  const scopeName =
    p.scope.type === "project"
      ? (listProjects(ctx, me).find((x) => x.projectId === p.scope.id)?.name ?? "プロジェクト")
      : (listBindings(ctx, me).find((x) => x.bindingId === p.scope.id)?.label ?? "会話");
  const parts: string[] = [];
  if (diff.enabling) parts.push("自動共有をオン");
  if (diff.removedRecipients.length) parts.push(`届く人から外す: ${diff.removedRecipients.map((r) => r.displayName).join("、")}`);
  if (diff.addedRecipients.length) parts.push(`届く人を追加: ${diff.addedRecipients.map((r) => r.displayName).join("、")}`);
  if (diff.addedContents.length) parts.push(`内容を追加: ${diff.addedContents.join("、")}`);
  if (diff.allowingSensitive) parts.push("機微な近況も共有");
  if (diff.relaxingExclusions) parts.push("除外をゆるめる");
  return `「${scopeName}」の共有設定: ${parts.join(" / ") || "変更"}`;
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
    after = parseRules(rulesInput, before);
  }
  return { before, after, projectRevision, diff: describeDiff(ctx, diffSettings(ctx, me, before, after)) };
}

const revisionConflict = () => conflict("revision_conflict", "設定が他の画面で変更されました。最新の設定を読み込んでからやり直してください");

export type SaveResult = { applied: true; revision: number; summary: string; diff: ReturnType<typeof describeDiff> };

/**
 * 設定を保存し、すぐ適用する。rules が null ならスレッドの設定を消して Project の設定に戻す
 */
export function saveSettings(ctx: Ctx, me: string, scope: Scope, rulesInput: unknown | null, baseRevision: number): SaveResult {
  const { after, diff, projectRevision } = computeChange(ctx, me, scope, rulesInput);
  const payload: SettingsPayload = { scope, rules: rulesInput === null ? null : after, baseRevision, projectRevision };
  const summary = summarizeSettings(ctx, me, payload, diff);
  const revision = applySettings(ctx, me, payload);
  audit(ctx, { actorId: me, action: "settings.save", target: scope.id, reason: diff.expands ? "expand" : "narrow_or_same" });
  return { applied: true, revision, summary, diff };
}

function applySettings(ctx: Ctx, me: string, p: SettingsPayload): number {
  let revision: number;
  if (p.rules === null) {
    if (readSettings(ctx, p.scope).revision !== p.baseRevision) throw revisionConflict();
    // 差分を計算したあとに Project の設定が変わっていたら、見せた内容と引き継ぐ内容がずれる
    if (p.projectRevision !== undefined) {
      const { projectId } = requireScope(ctx, me, p.scope);
      if (readSettings(ctx, { type: "project", id: projectId }).revision !== p.projectRevision) throw revisionConflict();
    }
    clearThreadSettings(ctx, me, p.scope.id);
    revision = 0;
  } else {
    revision = writeSettings(ctx, me, p.scope, p.rules, p.baseRevision);
  }
  return revision;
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
