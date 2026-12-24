/**
 * 共有設定と、宛先の決定（設計書 6.1 の評価順序）。
 * 宛先はプログラムで決め、LLM の判断を認可の根拠にしない。
 *  1. 本人・紐づけ・Project を解決する（呼び出し側）
 *  2. 明示した宛先（allowlist）だけを候補にし、blocked・revoked・抜けたグループは除く
 *  3. 分類・機微かどうかを設定と照合し、グループ共通の方針で禁じた分類はそのグループの経路から除く
 *  4. Safety Filter（safety.ts。呼び出し側で本文に適用）
 */
import { and, eq, inArray, notInArray, sql } from "drizzle-orm";
import { deliveries, persons, shareSettings, shareSettingsHistory, sharedContexts } from "../db/schema.ts";
import { newId } from "../lib/crypto.ts";
import { conflict } from "../errors.ts";
import { audit } from "./audit.ts";
import { isBlocked, isConnected } from "./connections.ts";
import type { Ctx } from "./context.ts";
import { deniedClassifications, membership, receivingMemberIds, sharedGroupIds, sharesActiveGroup } from "./groups.ts";
import { getPerson } from "./persons.ts";
import { type Classification, type Content, DEFAULT_RULES, type ShareRules, normalizeRules, refusalReason } from "./policy-types.ts";
import { requireBinding, requireProject } from "./projects.ts";

export type Scope = { type: "project"; id: string } | { type: "thread"; id: string };

export type StoredSettings = { rules: ShareRules; revision: number; policyRevision: number; saved: boolean };

export function readSettings(ctx: Ctx, scope: Scope): StoredSettings {
  const row = ctx.db
    .select()
    .from(shareSettings)
    .where(and(eq(shareSettings.scopeType, scope.type), eq(shareSettings.scopeId, scope.id)))
    .get();
  return row
    ? { rules: JSON.parse(row.rules) as ShareRules, revision: row.revision, policyRevision: row.policyRevision, saved: true }
    : { rules: DEFAULT_RULES, revision: 0, policyRevision: 0, saved: false };
}

/** スコープが本人のものか確かめ、スレッドならその Project も返す */
export function requireScope(ctx: Ctx, me: string, scope: Scope): { projectId: string } {
  if (scope.type === "project") {
    requireProject(ctx, me, scope.id);
    return { projectId: scope.id };
  }
  const b = requireBinding(ctx, me, null, scope.id);
  return { projectId: b.projectId };
}

/** 会話に適用される設定。スレッドに設定があればそれ、なければ Project の設定 */
export function effectiveSettings(ctx: Ctx, projectId: string, bindingId: string): { scope: Scope; settings: StoredSettings } {
  const thread = readSettings(ctx, { type: "thread", id: bindingId });
  if (thread.saved) return { scope: { type: "thread", id: bindingId }, settings: thread };
  return { scope: { type: "project", id: projectId }, settings: readSettings(ctx, { type: "project", id: projectId }) };
}

export type Via = { type: "person" } | { type: "group"; id: string };

export type Resolution = {
  /** 実際に届く人と、その経路 */
  recipients: Map<string, Via[]>;
  /** 除外した人（設定の除外・ブロック） */
  excluded: Set<string>;
  /** 宛先に選んだが、今は届かない人・グループ（接続が切れた・抜けたなど） */
  unreachable: { type: Via["type"]; id: string; reason: string }[];
};

/**
 * 設定から宛先を決める。classification を渡すと、その分類の近況が届く人だけにする（グループの方針も適用する）。
 * 渡さなければ、分類によらず届きうる人（設定画面の「実際に届く人」）を返す
 */
export function resolveRecipients(
  ctx: Ctx,
  owner: string,
  rules: ShareRules,
  content?: Content,
): Resolution {
  const out: Resolution = { recipients: new Map(), excluded: new Set(), unreachable: [] };
  if (content && refusalReason(rules, content)) return out;
  const add = (pid: string, via: Via) => {
    if (pid === owner) return;
    const list = out.recipients.get(pid) ?? [];
    list.push(via);
    out.recipients.set(pid, list);
  };

  for (const pid of rules.targets.persons) {
    // 個人は、接続済みか、同じグループにいる人だけ
    if (!getPerson(ctx, pid)) out.unreachable.push({ type: "person", id: pid, reason: "not_found" });
    else if (isConnected(ctx, owner, pid)) add(pid, { type: "person" });
    else if (sharesActiveGroup(ctx, owner, pid)) {
      // つながっておらず、同じグループにいるから届く人には、そのグループの方針も効く（どれか1つのグループが許せば届く）
      if (!content || sharedGroupIds(ctx, owner, pid).some((gid) => !deniedClassifications(ctx, gid).includes(content.classification))) {
        add(pid, { type: "person" });
      }
    } else out.unreachable.push({ type: "person", id: pid, reason: "not_connected" });
  }
  for (const gid of rules.targets.groups) {
    if (!membership(ctx, gid, owner)) {
      out.unreachable.push({ type: "group", id: gid, reason: "not_member" });
      continue;
    }
    if (content && deniedClassifications(ctx, gid).includes(content.classification)) continue;
    // グループをミュートしている人には、グループ宛ての近況は届かない
    for (const pid of receivingMemberIds(ctx, gid)) add(pid, { type: "group", id: gid });
  }

  const excludes = new Set(rules.excludes);
  for (const pid of [...out.recipients.keys()]) {
    if (excludes.has(pid) || isBlocked(ctx, owner, pid) || !getPerson(ctx, pid)) {
      out.recipients.delete(pid);
      out.excluded.add(pid);
    }
  }
  for (const pid of excludes) if (pid !== owner) out.excluded.add(pid);
  return out;
}

export type SettingsDiff = {
  expands: boolean;
  addedRecipients: string[];
  removedRecipients: string[];
  addedTargets: { type: Via["type"]; id: string }[];
  addedClassifications: Classification[];
  enabling: boolean;
  allowingSensitive: boolean;
  /** 除外（領域・言葉の条件・公開済みの成果だけ）をゆるめたか */
  relaxingExclusions: boolean;
};

/**
 * 変更が共有範囲を広げるか。オンにする・届く人や宛先が増える・内容が増える・機微を許す、のどれかなら広げる。
 * スレッドの設定は、今その会話に適用されている設定（なければ Project の設定）と比べる
 */
export function diffSettings(ctx: Ctx, owner: string, before: ShareRules, after: ShareRules): SettingsDiff {
  const b = normalizeRules(before);
  const a = normalizeRules(after);
  const rb = new Set(b.enabled ? resolveRecipients(ctx, owner, b).recipients.keys() : []);
  const ra = new Set(a.enabled ? resolveRecipients(ctx, owner, a).recipients.keys() : []);
  const addedRecipients = [...ra].filter((x) => !rb.has(x));
  const removedRecipients = [...rb].filter((x) => !ra.has(x));
  const addedTargets = a.enabled
    ? [
        ...a.targets.persons.filter((x) => !b.enabled || !b.targets.persons.includes(x)).map((id) => ({ type: "person" as const, id })),
        ...a.targets.groups.filter((x) => !b.enabled || !b.targets.groups.includes(x)).map((id) => ({ type: "group" as const, id })),
      ]
    : [];
  const addedClassifications = a.enabled ? a.classifications.filter((c) => !b.enabled || !b.classifications.includes(c)) : [];
  const enabling = a.enabled && !b.enabled;
  const allowingSensitive = a.enabled && a.allowSensitive && (!b.enabled || !b.allowSensitive);
  // 除外を外すのも広げる操作（excludes が減って届く人が増えれば addedRecipients に出る）
  const kept = <T,>(xs: T[] | undefined, ys: T[] | undefined) => (xs ?? []).every((x) => ys?.includes(x));
  const relaxingExclusions =
    a.enabled &&
    b.enabled &&
    (!kept(b.deniedDomains, a.deniedDomains) || !kept(b.customExclusions, a.customExclusions) || (!!b.publicResultsOnly && !a.publicResultsOnly));
  const expands = relaxingExclusions || enabling || addedRecipients.length > 0 || addedTargets.length > 0 || addedClassifications.length > 0 || allowingSensitive;
  return { expands, addedRecipients, removedRecipients, addedTargets, addedClassifications, enabling, allowingSensitive, relaxingExclusions };
}

/** 比べる相手（今その範囲に適用されている設定） */
export function currentRulesFor(ctx: Ctx, me: string, scope: Scope): { rules: ShareRules; revision: number } {
  const own = readSettings(ctx, scope);
  if (own.saved || scope.type === "project") return { rules: own.rules, revision: own.revision };
  const { projectId } = requireScope(ctx, me, scope);
  return { rules: readSettings(ctx, { type: "project", id: projectId }).rules, revision: 0 };
}

/** 共有の条件（AI が近況を選ぶときに見るもの）だけを比べる。宛先やオン・オフの変更では、条件の番号を変えない */
const conditions = (r: ShareRules) => JSON.stringify([r.classifications, r.allowSensitive, r.deniedDomains ?? [], r.customExclusions ?? [], r.publicResultsOnly ?? false]);

/** 共有の条件の、次の番号。人ごとに増え続け、戻らない */
function nextPolicyRevision(ctx: Ctx, me: string): number {
  return ctx.db.update(persons).set({ policyRevision: sql`${persons.policyRevision} + 1` }).where(eq(persons.id, me)).returning({ v: persons.policyRevision }).all()[0]!.v;
}

/**
 * 言葉の除外条件が増えたら、その範囲から送ってまだ渡していない近況を取り消す。
 * サーバは文の意味を判定できず、前の条件で送られた近況が新しい除外に当たるかを確かめられないため（分類・領域の除外は取得のときに確かめ直す）
 */
function dropUndeliveredIfExcluded(ctx: Ctx, me: string, scope: Scope, before: ShareRules, after: ShareRules) {
  if ((after.customExclusions ?? []).every((x) => before.customExclusions?.includes(x))) return;
  const ownSettings = ctx.db.select({ id: shareSettings.scopeId }).from(shareSettings).where(eq(shareSettings.scopeType, "thread"));
  const contexts = ctx.db
    .select({ id: sharedContexts.id })
    .from(sharedContexts)
    .where(
      and(
        eq(sharedContexts.ownerId, me),
        scope.type === "thread" ? eq(sharedContexts.bindingId, scope.id) : and(eq(sharedContexts.projectId, scope.id), notInArray(sharedContexts.bindingId, ownSettings)),
      ),
    );
  ctx.db
    .update(deliveries)
    .set({ status: "skipped", renderedBody: null, reservedUntil: null, reservedBy: null })
    .where(and(eq(deliveries.status, "pending"), inArray(deliveries.contextId, contexts)))
    .run();
}

/**
 * 設定を保存する。revision が今の値と違えば（他で変わっていれば）断る。
 * 広げる変更かどうかの確認は呼び出し側（settings.ts）で済ませる
 */
export function writeSettings(ctx: Ctx, me: string, scope: Scope, rules: ShareRules, baseRevision: number): number {
  requireScope(ctx, me, scope);
  const norm = normalizeRules(rules);
  const now = ctx.now.toISOString();
  return ctx.db.transaction(() => {
    const cur = readSettings(ctx, scope);
    if (cur.revision !== baseRevision) {
      throw conflict("revision_conflict", "設定が他の画面で変更されました。最新の設定を読み込んでからやり直してください", { revision: cur.revision });
    }
    const revision = cur.revision + 1;
    const before = currentRulesFor(ctx, me, scope).rules;
    const policyRevision = cur.saved && conditions(cur.rules) === conditions(norm) ? cur.policyRevision : nextPolicyRevision(ctx, me);
    if (cur.saved) {
      ctx.db
        .update(shareSettings)
        .set({ rules: JSON.stringify(norm), revision, policyRevision, updatedAt: now })
        .where(and(eq(shareSettings.scopeType, scope.type), eq(shareSettings.scopeId, scope.id)))
        .run();
    } else {
      ctx.db
        .insert(shareSettings)
        .values({ id: newId("set"), ownerId: me, scopeType: scope.type, scopeId: scope.id, rules: JSON.stringify(norm), revision, policyRevision, updatedAt: now })
        .run();
    }
    dropUndeliveredIfExcluded(ctx, me, scope, before, norm);
    ctx.db
      .insert(shareSettingsHistory)
      .values({ id: newId("shh"), ownerId: me, scopeType: scope.type, scopeId: scope.id, rules: JSON.stringify(norm), revision, createdAt: now })
      .run();
    audit(ctx, { actorId: me, action: "policy.save", target: `${scope.type}:${scope.id}`, reason: `revision=${revision}` });
    return revision;
  });
}

/** スレッドの設定を消して、Project の設定に戻す（狭める・広げるの判定は呼び出し側） */
export function clearThreadSettings(ctx: Ctx, me: string, bindingId: string) {
  const { projectId } = requireBinding(ctx, me, null, bindingId);
  const scope: Scope = { type: "thread", id: bindingId };
  const before = readSettings(ctx, scope).rules;
  ctx.db.delete(shareSettings).where(and(eq(shareSettings.scopeType, "thread"), eq(shareSettings.scopeId, bindingId))).run();
  dropUndeliveredIfExcluded(ctx, me, scope, before, readSettings(ctx, { type: "project", id: projectId }).rules);
  audit(ctx, { actorId: me, action: "policy.clear_thread", target: `thread:${bindingId}` });
}
