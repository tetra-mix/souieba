/**
 * 初期設定（オンボーディング）の状態機械。
 * 質問・選択肢・今どこかはサーバが持ち、MCP Apps・Web・テキストのどの表示でも同じものを使う。
 * 答えは session に貯めるだけで、review で主人が確定したときに、参加・グループ作成・共有設定・招待リンクを1つのトランザクションで適用する。
 * 共有先（だれに）と招待への参加は別の判断なので、「参加だけする」も選べる。
 */
import { and, desc, eq, gt, inArray, isNull, ne } from "drizzle-orm";
import { agentConnections, hostPersistence, onboardingOperations, onboardingSessions } from "../db/schema.ts";
import { badRequest, conflict, gone, insufficientScope, notFound } from "../errors.ts";
import { SecretBox, newId, sha256 } from "../lib/crypto.ts";
import { DAY_MS, isoAfter } from "../lib/time.ts";
import { audit } from "./audit.ts";
import { isConnected, listConnections } from "./connections.ts";
import type { Ctx, Principal } from "./context.ts";
import { activeGroup, createGroup, listMyGroups, membership, validName } from "./groups.ts";
import { type PersistenceStatus, isSaved, markPersistence, persistenceState } from "./host-persistence.ts";
import { type PersistenceInstructions, currentInstructions, describeAllowed, describeExclusions } from "./instructions.ts";
import { type InviteSecret, acceptInviteRow, incomingGroupInvites, insertInvite, inviteUrl, isInviteUsable, newInviteSecret, pendingSignupInvite, respondGroupInvite } from "./invites.ts";
import { displayNames, getPerson } from "./persons.ts";
import { readSettings } from "./policy.ts";
import { CUSTOM_EXCLUSIONS_MAX_CHARS, type Classification, DEFAULT_RULES, type ShareRules, normalizeRules } from "./policy-types.ts";
import { createProject, defaultProject, findProjectByName, setDefaultProject } from "./projects.ts";
import { scanSecrets } from "./scanner.ts";
import { saveSettings } from "./settings.ts";

const SESSION_TTL_MS = DAY_MS;
/** 初期設定で作るプロジェクトの名前（主人には見せる必要のない、送り先の入れ物） */
const DEFAULT_PROJECT_NAME = "近況";
const GROUP_INVITE_USES = 10;
/** 共有先の選択肢に出す数。多い人は設定画面で選ぶ */
const MAX_DESTINATIONS = 8;
/** Web の画面からの初期設定（AI ホストとの接続がない） */
const WEB_CONNECTION = "web";

export type OnboardingStep = "select_group" | "create_group" | "select_sharing_scope" | "select_exclusions" | "review" | "host_persistence" | "completed";
export type OnboardingFlow = "invited" | "existing_group" | "existing_friend" | "new_group" | "existing_user" | "additional_host";
export type OnboardingOption = { id: string; label: string; description?: string };

export type OnboardingView = {
  sessionId: string;
  revision: number;
  flow: OnboardingFlow;
  status: "in_progress" | "sharing_configured" | "completed";
  step: {
    id: OnboardingStep;
    current: number;
    total: number;
    title: string;
    description?: string;
    inputType: "single_choice" | "text" | "review" | "persistence";
    options: OnboardingOption[];
    /** 選択と一緒に customValue で渡せる自由入力（グループの名前・追加の除外） */
    customInput?: { label: string; placeholder?: string; maxLength: number; defaults?: Record<string, string> };
    /** review と completed で見せる、設定の中身 */
    summary?: { label: string; value: string }[];
    canGoBack: boolean;
  };
  persistence?: PersistenceInstructions;
  persistenceStatus?: PersistenceStatus;
  inviteUrl?: string;
};

const PURPOSES = {
  friends: { label: "友人", name: "友だち", description: "ふだんの友だちと近況を伝え合う" },
  activity: { label: "活動仲間", name: "活動仲間", description: "研究室・サークル・開発の仲間と伝え合う" },
  family: { label: "家族", name: "家族", description: "家族と近況を伝え合う" },
} as const;

const SHARING_PRESETS: Record<string, { label: string; description: string; classifications: Classification[]; publicResultsOnly?: boolean }> = {
  everyday: { label: "幅広く共有（おすすめ）", description: "活動の途中経過や工夫に加えて、日常の出来事も伝える", classifications: ["progress", "method", "result", "life"] },
  activities: { label: "活動を中心に共有", description: "進み具合・試したこと・成果を伝える。日常の出来事は伝えない", classifications: ["progress", "method", "result"] },
  public_results: { label: "公開した成果だけ", description: "公開済みの成果だけを伝える", classifications: ["result"], publicResultsOnly: true },
};

const EXCLUSION_PRESETS: Record<string, { label: string; description?: string; deniedDomains: NonNullable<ShareRules["deniedDomains"]> }> = {
  exclude_work: { label: "仕事に関することは共有しない", description: "仕事の話が少しでも混ざる近況も止める", deniedDomains: ["work"] },
  exclude_work_and_private: { label: "仕事や私的な話は共有しない", description: "趣味・学校・研究などの活動だけを伝える", deniedDomains: ["work", "personal"] },
  no_additional_exclusions: { label: "追加の除外設定なし", description: "秘密情報や、非公開と言ったことは、いつも共有しない", deniedDomains: [] },
};

type Answers = {
  /** 共有先: new・group:<id>・invite:<id>・friend:<personId> */
  destination?: string;
  /** 共有先を選ぶ画面を出すか（候補が1つなら出さず、review から変えられる） */
  pick?: boolean;
  groupName?: string;
  preset?: string;
  exclusion?: string;
  customExclusions?: string[];
  /** 設定済みの人が、やり直しを選んだ */
  restart?: boolean;
};

type Result = { inviteId?: string; inviteCodeEnc?: string; joinedOnly?: boolean };
type Row = typeof onboardingSessions.$inferSelect;

const connectionKey = (p: Principal) => p.connectionId ?? WEB_CONNECTION;
const answersOf = (row: Row) => JSON.parse(row.answers) as Answers;

// ---- 共有先の候補 ----

type Destination = OnboardingOption & { kind: "invite" | "group" | "friend"; joins: boolean };

function destinations(ctx: Ctx, me: string): Destination[] {
  const out: Destination[] = [];
  const signup = pendingSignupInvite(ctx, me);
  if (signup) {
    const from = getPerson(ctx, signup.inviterId)!.displayName;
    out.push(
      signup.kind === "group"
        ? { id: `invite:${signup.id}`, kind: "invite", joins: true, label: `グループ「${activeGroup(ctx, signup.groupId!)!.name}」`, description: `${from} さんからの招待` }
        : { id: `invite:${signup.id}`, kind: "invite", joins: true, label: `${from} さん`, description: "招待してくれた人とフレンドになる" },
    );
  }
  for (const i of incomingGroupInvites(ctx, me)) {
    if (i.inviteId !== signup?.id) out.push({ id: `invite:${i.inviteId}`, kind: "invite", joins: true, label: `グループ「${i.group.name}」`, description: `${i.inviter.displayName} さんからの招待` });
  }
  for (const g of listMyGroups(ctx, me)) {
    out.push({ id: `group:${g.groupId}`, kind: "group", joins: false, label: `グループ「${g.name}」`, description: `メンバー ${g.members.length} 人` });
  }
  for (const c of listConnections(ctx, me)) {
    if (c.status === "accepted") out.push({ id: `friend:${c.personId}`, kind: "friend", joins: false, label: `${c.displayName} さん`, description: "フレンド" });
  }
  return out;
}

/** 流れと、選ぶまでもない共有先を決める。届いた招待・参加中のグループ・フレンドの順に見る */
function planFlow(all: Destination[]): { flow: OnboardingFlow; destination?: string } {
  for (const [kind, flow] of [["invite", "invited"], ["group", "existing_group"], ["friend", "existing_friend"]] as const) {
    const xs = all.filter((d) => d.kind === kind);
    if (xs.length) return { flow, destination: xs.length === 1 ? xs[0]!.id : undefined };
  }
  return { flow: "new_group", destination: "new" };
}

// ---- 状態の読み書き ----

function defaultSettings(ctx: Ctx, me: string) {
  const project = defaultProject(ctx, me);
  return project ? { project, settings: readSettings(ctx, { type: "project", id: project.projectId }) } : null;
}

const isConfigured = (ctx: Ctx, me: string) => defaultSettings(ctx, me)?.settings.saved ?? false;

function latest(ctx: Ctx, me: string, connectionId: string): Row | undefined {
  return ctx.db
    .select()
    .from(onboardingSessions)
    .where(and(eq(onboardingSessions.personId, me), eq(onboardingSessions.connectionId, connectionId), gt(onboardingSessions.expiresAt, ctx.now.toISOString())))
    .orderBy(desc(onboardingSessions.createdAt))
    .get();
}

function discard(ctx: Ctx, me: string, connectionId: string) {
  const mine = and(eq(onboardingSessions.personId, me), eq(onboardingSessions.connectionId, connectionId));
  ctx.db.delete(onboardingOperations).where(inArray(onboardingOperations.sessionId, ctx.db.select({ id: onboardingSessions.id }).from(onboardingSessions).where(mine))).run();
  ctx.db.delete(onboardingSessions).where(mine).run();
}

function create(ctx: Ctx, me: string, connectionId: string, v: { flow: OnboardingFlow; step: OnboardingStep; status: Row["status"]; answers: Answers }): Row {
  const now = ctx.now.toISOString();
  return ctx.db
    .insert(onboardingSessions)
    .values({ id: newId("obs"), personId: me, connectionId, flow: v.flow, step: v.step, answers: JSON.stringify(v.answers), status: v.status, createdAt: now, updatedAt: now, expiresAt: isoAfter(ctx.now, SESSION_TTL_MS) })
    .returning()
    .all()[0]!;
}

function update(ctx: Ctx, row: Row, set: { step: OnboardingStep; answers?: Answers; status?: Row["status"]; result?: Result }): Row {
  return ctx.db
    .update(onboardingSessions)
    .set({
      step: set.step,
      ...(set.answers ? { answers: JSON.stringify(set.answers) } : {}),
      ...(set.status ? { status: set.status } : {}),
      ...(set.result ? { result: JSON.stringify(set.result) } : {}),
      revision: row.revision + 1,
      updatedAt: ctx.now.toISOString(),
      expiresAt: isoAfter(ctx.now, SESSION_TTL_MS),
    })
    .where(eq(onboardingSessions.id, row.id))
    .returning()
    .all()[0]!;
}

/** この人の、この接続の session だけを返す。他人のものは、あることも知らせない */
function requireSession(ctx: Ctx, p: Principal, sessionId: string): Row {
  const row = ctx.db.select().from(onboardingSessions).where(eq(onboardingSessions.id, sessionId)).get();
  if (!row || row.personId !== p.personId || row.connectionId !== connectionKey(p)) throw notFound("初期設定");
  if (row.expiresAt <= ctx.now.toISOString()) throw gone("onboarding_expired", "初期設定の期限が切れました。souieba_onboarding_start で始め直してください");
  return row;
}

const staleStep = (row: Row) =>
  conflict("onboarding_conflict", "初期設定がほかの画面で進んでいます。souieba_onboarding_start で今のステップを取り直してください", { stepId: row.step, revision: row.revision });

/** 今の答えで通る画面の順番 */
function pathOf(a: Answers, connectionId: string): OnboardingStep[] {
  return [
    ...(a.pick ? (["select_group"] as const) : []),
    ...(a.destination === "new" ? (["create_group"] as const) : []),
    "select_sharing_scope",
    "select_exclusions",
    "review",
    ...(connectionId === WEB_CONNECTION ? [] : (["host_persistence"] as const)),
  ];
}

/** まだ答えていない最初の画面。すべて答えていれば review */
function nextStep(a: Answers): OnboardingStep {
  if (!a.destination) return "select_group";
  if (a.destination === "new" && !a.groupName) return "create_group";
  if (!a.preset) return "select_sharing_scope";
  if (!a.exclusion) return "select_exclusions";
  return "review";
}

// ---- 開始・再開 ----

export async function startOnboarding(ctx: Ctx, p: Principal, opts: { restart?: boolean } = {}): Promise<OnboardingView> {
  const me = p.personId;
  const conn = connectionKey(p);
  const row = ctx.db.transaction(() => {
    const configured = isConfigured(ctx, me);
    const current = opts.restart ? undefined : latest(ctx, me, conn);
    // 途中のものは続きから。ただし、始めたあとに別の AI や画面で設定が済んでいたら、設定済みとして扱う
    if (current && current.status !== "completed" && !(current.status === "in_progress" && configured && !answersOf(current).restart)) return current;
    if (configured && !opts.restart) return configuredSession(ctx, me, conn, current);
    discard(ctx, me, conn);
    const { flow, destination } = planFlow(destinations(ctx, me));
    const answers: Answers = { destination, pick: !destination, ...(configured ? { restart: true } : {}) };
    return create(ctx, me, conn, { flow, step: nextStep(answers), status: "in_progress", answers });
  });
  return viewOf(ctx, row);
}

/** 設定済みの人。グループや共有範囲は聞き直さず、この AI の永続指示だけを案内する */
function configuredSession(ctx: Ctx, me: string, conn: string, current: Row | undefined): Row {
  const { status, updateRequired } = persistenceState(ctx, me, conn);
  const settled = conn === WEB_CONNECTION || status === "unsupported" || (isSaved(status) && !updateRequired);
  const next = settled ? ({ step: "completed", status: "completed" } as const) : ({ step: "host_persistence", status: "sharing_configured" } as const);
  if (current?.status === "completed") return next.step === "completed" ? current : update(ctx, current, next);
  discard(ctx, me, conn);
  const savedElsewhere = ctx.db
    .select({ status: hostPersistence.status })
    .from(hostPersistence)
    .innerJoin(agentConnections, eq(agentConnections.id, hostPersistence.connectionId))
    .where(and(eq(hostPersistence.personId, me), ne(hostPersistence.connectionId, conn), isNull(agentConnections.revokedAt)))
    .all()
    .some((r) => isSaved(r.status));
  return create(ctx, me, conn, { flow: !settled && savedElsewhere ? "additional_host" : "existing_user", answers: {}, ...next });
}

// ---- 回答 ----

export type SubmitInput = { sessionId: string; stepId: string; revision: number; optionId: string; customValue?: string; idempotencyKey: string };

export async function submitOnboarding(ctx: Ctx, p: Principal, input: SubmitInput): Promise<OnboardingView> {
  const requestHash = await sha256(JSON.stringify([input.stepId, input.revision, input.optionId, input.customValue ?? null]));
  // 招待コードの生成と暗号化は非同期なので、トランザクションの前に済ませる
  const before = requireSession(ctx, p, input.sessionId);
  let invite: { secret: InviteSecret; codeEnc: string } | undefined;
  if (before.step === "review" && input.optionId === "confirm" && answersOf(before).destination === "new") {
    const secret = await newInviteSecret();
    invite = { secret, codeEnc: await new SecretBox(ctx.config.secretKey).seal(secret.code, `onboarding:${before.id}`) };
  }
  const row = ctx.db.transaction(() => {
    // 待っている間に別の要求が進めているかもしれないので、読み直してから確かめる
    const cur = requireSession(ctx, p, input.sessionId);
    const done = ctx.db
      .select()
      .from(onboardingOperations)
      .where(and(eq(onboardingOperations.sessionId, cur.id), eq(onboardingOperations.idempotencyKey, input.idempotencyKey)))
      .get();
    if (done) {
      if (done.requestHash !== requestHash) throw conflict("idempotency_mismatch", "この idempotencyKey は別の回答に使われています。新しい回答には新しいキーを使ってください");
      return cur;
    }
    if (cur.step !== input.stepId || cur.revision !== input.revision || cur.step === "completed") throw staleStep(cur);
    const next = applyAnswer(ctx, p, cur, input, invite);
    ctx.db.insert(onboardingOperations).values({ sessionId: cur.id, idempotencyKey: input.idempotencyKey, requestHash, resultingRevision: next.revision, createdAt: ctx.now.toISOString() }).run();
    return next;
  });
  return viewOf(ctx, row);
}

function applyAnswer(ctx: Ctx, p: Principal, row: Row, input: SubmitInput, invite: { secret: InviteSecret; codeEnc: string } | undefined): Row {
  const step = stepView(ctx, row);
  const { optionId } = input;
  if (!step.options.some((o) => o.id === optionId)) {
    throw badRequest("invalid_option", "この画面にない選択肢です。options の id から選んでください", { stepId: row.step, options: step.options.map((o) => o.id) });
  }
  const custom = input.customValue?.trim() || undefined;
  // 聞いていない自由入力を黙って捨てると、主人が伝えた除外が消えたことに気づけない
  if (custom && !step.customInput) throw badRequest("invalid_arguments", "この画面では customValue を受け取りません。追加の除外は「除外」の画面で渡してください");
  const a = answersOf(row);
  const advance = (patch: Answers) => {
    const answers = { ...a, ...patch };
    return update(ctx, row, { step: nextStep(answers), answers });
  };
  switch (row.step as OnboardingStep) {
    case "select_group":
      return advance({ destination: optionId });
    case "create_group":
      return advance({ groupName: validName(custom ?? PURPOSES[optionId as keyof typeof PURPOSES].name, "グループ名") });
    case "select_sharing_scope":
      return advance({ preset: optionId });
    case "select_exclusions": {
      const customExclusions = custom ? parseCustomExclusions(custom) : [];
      const all = [...(defaultSettings(ctx, p.personId)?.settings.rules.customExclusions ?? []), ...customExclusions];
      if (all.join("").length > CUSTOM_EXCLUSIONS_MAX_CHARS) throw badRequest("invalid_settings", `除外条件は、今あるものと合わせて ${CUSTOM_EXCLUSIONS_MAX_CHARS} 文字までです`);
      return advance({ exclusion: optionId, customExclusions });
    }
    case "review": {
      if (optionId === "change_destination") return update(ctx, row, { step: "select_group", answers: { ...a, pick: true, destination: undefined, groupName: undefined } });
      if (optionId === "join_only") {
        joinDestination(ctx, p, a.destination!);
        return update(ctx, row, { step: "completed", status: "completed", result: { joinedOnly: true } });
      }
      const result = applySetup(ctx, p, row, a, invite);
      return row.connectionId === WEB_CONNECTION
        ? update(ctx, row, { step: "completed", status: "completed", result })
        : update(ctx, row, { step: "host_persistence", status: "sharing_configured", result });
    }
    case "host_persistence":
      // 選んだだけでは、保存できたとは扱わない。保存の結果は souieba_host_persistence_report で受け取る
      if (optionId === "later") markPersistence(ctx, p.personId, row.connectionId, "skipped", null);
      else markPersistence(ctx, p.personId, row.connectionId, "pending", optionId === "manual" ? "manual_copy" : null);
      return update(ctx, row, { step: "completed", status: "completed" });
    default:
      throw staleStep(row);
  }
}

function parseCustomExclusions(raw: string): string[] {
  const xs = raw.split(/\n+/).map((x) => x.replace(/\s+/g, " ").trim()).filter(Boolean).slice(0, 20);
  if (xs.some((x) => scanSecrets(x).length > 0)) throw badRequest("invalid_settings", "除外条件に、秘密情報や個人情報らしき文字列が含まれています。具体的な値は書かず、種類で書いてください");
  return xs;
}

/** 設定を確定する前なら、1つ前の画面に戻る */
export async function backOnboarding(ctx: Ctx, p: Principal, input: { sessionId: string; revision: number }): Promise<OnboardingView> {
  const row = ctx.db.transaction(() => {
    const cur = requireSession(ctx, p, input.sessionId);
    if (cur.revision !== input.revision) throw staleStep(cur);
    const prev = previousStep(cur);
    if (!prev) throw badRequest("cannot_go_back", cur.status === "in_progress" ? "最初の画面です" : "設定は適用済みです。変えるときは souieba_policy_set か設定画面を使ってください");
    return update(ctx, cur, { step: prev });
  });
  return viewOf(ctx, row);
}

function previousStep(row: Row): OnboardingStep | undefined {
  if (row.status !== "in_progress") return undefined;
  const path = pathOf(answersOf(row), row.connectionId);
  return path[path.indexOf(row.step as OnboardingStep) - 1];
}

/** 永続指示の保存が報告されたら、その画面を終える */
export function finishPersistenceStep(ctx: Ctx, me: string, connectionId: string) {
  const row = latest(ctx, me, connectionId);
  if (row?.step === "host_persistence") update(ctx, row, { step: "completed", status: "completed" });
}

// ---- 適用 ----

type Target = { groupId: string } | { personId: string };

/** 選んだ共有先に参加し（要れば）、届ける相手を返す。候補でなくなっていたら断る */
function joinDestination(ctx: Ctx, p: Principal, destination: string): Target {
  const me = p.personId;
  const [kind, id] = destination.split(":") as [string, string];
  if (kind === "invite") {
    if (!p.scopes.has("connections:write")) throw insufficientScope("connections:write");
    const signup = pendingSignupInvite(ctx, me);
    if (signup?.id === id) {
      const r = acceptInviteRow(ctx, me, signup);
      return r.kind === "group" ? { groupId: r.groupId } : { personId: r.personId };
    }
    if (incomingGroupInvites(ctx, me).some((i) => i.inviteId === id)) return { groupId: respondGroupInvite(ctx, me, id, true).groupId };
    throw gone("invite_expired", "この招待は使えなくなりました。招待した人に新しい招待を頼むか、別の共有先を選んでください");
  }
  if (kind === "group" && membership(ctx, id, me)) return { groupId: id };
  if (kind === "friend" && isConnected(ctx, me, id)) return { personId: id };
  throw badRequest("invalid_option", "選んだ共有先は、もう使えません。別の共有先を選んでください");
}

/** 今の設定に、答えを重ねた共有設定（宛先は含めない）。確認の画面と適用で同じものを使う */
function plannedRules(ctx: Ctx, me: string, a: Answers): ShareRules {
  const cur = defaultSettings(ctx, me)?.settings;
  const base = cur?.saved ? cur.rules : DEFAULT_RULES;
  const preset = SHARING_PRESETS[a.preset!]!;
  return normalizeRules({
    ...base,
    enabled: true,
    classifications: preset.classifications,
    publicResultsOnly: preset.publicResultsOnly ?? false,
    // 選択肢にない領域と、言葉で書いた除外は、やり直しても消さない（消すのは設定画面か souieba_policy_set で）
    deniedDomains: [...(base.deniedDomains ?? []).filter((d) => d !== "work" && d !== "personal"), ...EXCLUSION_PRESETS[a.exclusion!]!.deniedDomains],
    customExclusions: [...(base.customExclusions ?? []), ...(a.customExclusions ?? [])],
  });
}

function applySetup(ctx: Ctx, p: Principal, row: Row, a: Answers, invite: { secret: InviteSecret; codeEnc: string } | undefined): Result {
  const me = p.personId;
  if (isConfigured(ctx, me) && !a.restart) throw staleStep(row);
  const rules = plannedRules(ctx, me, a);

  let target: Target;
  const result: Result = {};
  if (a.destination === "new") {
    if (!p.scopes.has("connections:write")) throw insufficientScope("connections:write");
    // 確定の直前に共有先を変えた要求とすれ違うと、招待コードがない
    if (!invite) throw staleStep(row);
    const { groupId } = createGroup(ctx, me, a.groupName!);
    result.inviteId = insertInvite(ctx, me, { kind: "group", groupId, maxUses: GROUP_INVITE_USES }, invite.secret).inviteId;
    result.inviteCodeEnc = invite.codeEnc;
    target = { groupId };
  } else {
    target = joinDestination(ctx, p, a.destination!);
  }

  const project = defaultProject(ctx, me) ?? findProjectByName(ctx, me, DEFAULT_PROJECT_NAME) ?? createProject(ctx, me, DEFAULT_PROJECT_NAME);
  setDefaultProject(ctx, me, project.projectId);
  const scope = { type: "project" as const, id: project.projectId };
  const next: ShareRules = {
    ...rules,
    targets: {
      groups: "groupId" in target ? [...rules.targets.groups, target.groupId] : rules.targets.groups,
      persons: "personId" in target ? [...rules.targets.persons, target.personId] : rules.targets.persons,
    },
    // 共有先に選んだ人は、除く人から外す
    excludes: "personId" in target ? rules.excludes.filter((x) => x !== target.personId) : rules.excludes,
    // 省略は「今の値を残す」なので、除外なしを選んだことをはっきり渡す
    deniedDomains: rules.deniedDomains ?? [],
    customExclusions: rules.customExclusions ?? [],
    publicResultsOnly: rules.publicResultsOnly ?? false,
  };
  saveSettings(ctx, me, scope, next, readSettings(ctx, scope).revision);
  audit(ctx, { actorId: me, action: "onboarding.apply", target: row.id, reason: row.flow });
  return result;
}

// ---- 表示 ----

type StepView = Omit<OnboardingView["step"], "id" | "current" | "total" | "canGoBack">;

const options = (xs: Record<string, { label: string; description?: string }>): OnboardingOption[] =>
  Object.entries(xs).map(([id, x]) => ({ id, label: x.label, ...(x.description ? { description: x.description } : {}) }));

function ruleSummary(rules: ShareRules) {
  return [
    { label: "共有する内容", value: describeAllowed(rules) },
    { label: "共有しない内容", value: [...describeExclusions(rules), "秘密情報や、非公開と言ったこと"].join("、") },
  ];
}

/** 今の宛先の名前（設定済みの人・やり直しの人に見せる） */
function currentTargets(ctx: Ctx, me: string): string[] {
  const { targets } = defaultSettings(ctx, me)?.settings.rules ?? DEFAULT_RULES;
  const names = displayNames(ctx, targets.persons);
  return [
    ...targets.groups.filter((g) => membership(ctx, g, me)).map((g) => `グループ「${activeGroup(ctx, g)!.name}」`),
    ...targets.persons.filter((x) => names.has(x)).map((x) => `${names.get(x)} さん`),
  ];
}

function stepView(ctx: Ctx, row: Row): StepView {
  const me = row.personId;
  const a = answersOf(row);
  switch (row.step as OnboardingStep) {
    case "select_group":
      return {
        title: "だれと近況を共有しますか",
        inputType: "single_choice",
        options: [
          ...destinations(ctx, me).slice(0, MAX_DESTINATIONS).map(({ id, label, description }) => ({ id, label, description })),
          { id: "new", label: "新しいグループを作る", description: "作ったあとに、招待リンクを渡せます" },
        ],
      };
    case "create_group":
      return {
        title: "どんなグループを作りますか",
        description: "名前はそのままでも、変えてもかまいません。",
        inputType: "single_choice",
        options: options(PURPOSES),
        customInput: { label: "グループの名前", maxLength: 60, defaults: Object.fromEntries(Object.entries(PURPOSES).map(([k, v]) => [k, v.name])) },
      };
    case "select_sharing_scope":
      return { title: "どんな近況を共有しますか", description: "AI が会話の中から1〜2文にまとめて伝えます。会話の全文は送りません。", inputType: "single_choice", options: options(SHARING_PRESETS) };
    case "select_exclusions":
      return {
        title: "共有しないものはありますか",
        inputType: "single_choice",
        options: options(EXCLUSION_PRESETS),
        customInput: { label: "ほかに共有しないこと（なくてもかまいません）", placeholder: "例: 未公開の研究の内容", maxLength: CUSTOM_EXCLUSIONS_MAX_CHARS },
      };
    case "review": {
      const dest = a.destination === "new" ? { label: `新しいグループ「${a.groupName}」`, description: "作成して、招待リンクを用意します", joins: false } : destinations(ctx, me).find((d) => d.id === a.destination);
      const change = { id: "change_destination", label: "共有先を変える" };
      if (!dest) return { title: "共有先を選び直してください", description: "選んだ共有先は、使えなくなりました。", inputType: "review", options: [change] };
      const kept = currentTargets(ctx, me);
      return {
        title: "この内容で始めますか",
        description: "始めると、AI が送る近況は1件ごとの確認なしで届きます。いつでも止められます。",
        inputType: "review",
        summary: [
          { label: dest.joins ? "参加して共有する相手" : "共有する相手", value: `${dest.label}${dest.description ? `（${dest.description}）` : ""}` },
          ...(kept.length ? [{ label: "これまでの共有先（残ります）", value: kept.join("、") }] : []),
          ...ruleSummary(plannedRules(ctx, me, a)),
        ],
        options: [
          { id: "confirm", label: dest.joins ? "参加して共有を始める" : "共有を始める" },
          ...(dest.joins ? [{ id: "join_only", label: "参加だけする", description: "近況は受け取り、自分の近況はまだ共有しない" }] : []),
          change,
        ],
      };
    }
    case "host_persistence":
      return {
        title: "新しいチャットでも Souieba を使えるように、AI に設定を覚えてもらいましょう",
        inputType: "persistence",
        summary: configuredSummary(ctx, me),
        options: [
          { id: "remember", label: "AI に設定を覚えてもらう", description: "カスタム指示やメモリに、AI が追加します。今ある指示は消しません" },
          { id: "manual", label: "自分で設定する", description: "指示の文をコピーして、AI の設定画面に貼り付けます" },
          { id: "later", label: "今は設定しない" },
        ],
      };
    default:
      return { ...completedText(ctx, row), inputType: "review", options: [] };
  }
}

function configuredSummary(ctx: Ctx, me: string) {
  const s = defaultSettings(ctx, me)?.settings;
  if (!s?.saved) return undefined;
  return [
    { label: "自動の共有", value: s.rules.enabled ? "オン" : "停止中" },
    { label: "共有する相手", value: currentTargets(ctx, me).join("、") || "まだいません" },
    ...ruleSummary(s.rules),
  ];
}

function completedText(ctx: Ctx, row: Row): { title: string; description?: string; summary?: { label: string; value: string }[] } {
  const me = row.personId;
  if ((JSON.parse(row.result ?? "{}") as Result).joinedOnly && !isConfigured(ctx, me)) {
    return { title: "参加しました", description: "友人の近況を受け取れます。自分の近況は、まだだれにも共有していません。" };
  }
  const summary = configuredSummary(ctx, me);
  if (row.connectionId === WEB_CONNECTION) {
    return { title: "共有設定は完了しました", description: "新しいチャットでも使えるように、使っている AI のカスタム指示に下の文を追加してください。", summary };
  }
  const { status, updateRequired } = persistenceState(ctx, me, row.connectionId);
  if (updateRequired) return { title: "共有設定は完了しました", description: "AI に保存した指示が、今の設定より古くなっています。下の文に置き換えてください。", summary };
  if (isSaved(status)) return { title: "設定が終わりました", description: "新しいチャットでも、そのまま使えます。", summary };
  if (status === "skipped") return { title: "共有設定は完了しました", description: "新しいチャットでの自動利用は、設定していません。", summary };
  if (status === "unsupported") return { title: "共有設定は完了しました", description: "この AI は設定を覚えられません。使うときは、チャットで Souieba と伝えてください。", summary };
  return { title: "共有設定は完了しました", description: "新しいチャットでの自動利用は未確認です。", summary };
}

async function viewOf(ctx: Ctx, row: Row): Promise<OnboardingView> {
  const step = row.step as OnboardingStep;
  const configured = row.status !== "in_progress";
  // 設定済みの人の案内は、永続指示の画面だけ
  const path = row.flow === "existing_user" || row.flow === "additional_host" ? (["host_persistence"] as OnboardingStep[]) : pathOf(answersOf(row), row.connectionId);
  const index = path.indexOf(step);
  const web = row.connectionId === WEB_CONNECTION;
  const persistence = configured ? currentInstructions(ctx, row.personId) : null;
  const result = JSON.parse(row.result ?? "{}") as Result;
  const url =
    result.inviteCodeEnc && result.inviteId && isInviteUsable(ctx, result.inviteId)
      ? inviteUrl(ctx, await new SecretBox(ctx.config.secretKey).open(result.inviteCodeEnc, `onboarding:${row.id}`))
      : undefined;
  return {
    sessionId: row.id,
    revision: row.revision,
    flow: row.flow as OnboardingFlow,
    status: row.status,
    step: { id: step, current: index < 0 ? path.length : index + 1, total: path.length, ...stepView(ctx, row), canGoBack: !!previousStep(row) },
    ...(persistence ? { persistence } : {}),
    ...(persistence && !web ? { persistenceStatus: persistenceState(ctx, row.personId, row.connectionId).status } : {}),
    ...(url ? { inviteUrl: url } : {}),
  };
}

/** 画面を出せないホストのモデルに渡す文。1画面ぶんだけを、番号つきの選択肢で */
export function onboardingText(v: OnboardingView): string {
  const s = v.step;
  const lines = [`【${s.title}】${s.id === "completed" ? "" : `（${s.current}/${s.total}）`}`];
  if (s.description) lines.push(s.description);
  for (const x of s.summary ?? []) lines.push(`- ${x.label}: ${x.value}`);
  s.options.forEach((o, i) => lines.push(`${i + 1}. ${o.label}${o.description ? ` — ${o.description}` : ""}（optionId: ${o.id}）`));
  if (s.customInput) lines.push(`自由入力（customValue）: ${s.customInput.label}`);
  if (v.inviteUrl) lines.push(`招待リンク（7日間・${GROUP_INVITE_USES}回まで）: ${v.inviteUrl}`);
  lines.push("");
  if (s.options.length) {
    lines.push(
      "進め方: Souieba の画面が表示されていれば、主人がそこで選ぶのを待ちます。なければ、カードやボタンの選択 UI、それもなければ番号つきの選択肢で、この1画面だけを見せてください。主人が選んだら souieba_onboarding_submit を呼びます。主人の代わりに選んだり、選択肢の意味を変えたりしないでください。",
      `sessionId: ${v.sessionId} / stepId: ${s.id} / revision: ${v.revision}`,
    );
  }
  if (v.persistence && v.persistenceStatus !== "host_reported" && v.persistenceStatus !== "user_confirmed" && v.persistenceStatus !== "skipped") {
    lines.push(
      s.id === "completed"
        ? "次にすること: 主人が「AI に覚えてもらう」を選んだなら、次の指示を、あなたが使える永続指示かメモリの機能で保存します（今ある指示は消さず、Souieba の部分だけを足すか置き換える）。使える機能がなければ、指示の文をそのまま見せ、設定画面に貼り付けてもらいます。終わったら souieba_host_persistence_report で結果を報告してください。保存できたと確かめられないときは unverified にし、「新しいチャットでの自動利用は未確認です」と伝えます。"
        : "保存する指示（主人が選んだあとに使います）:",
      `instructionVersion: ${v.persistence.version} / policyRevision: ${v.persistence.policyRevision}`,
      "```",
      v.persistence.instruction,
      "```",
    );
  }
  return lines.join("\n").trim();
}
