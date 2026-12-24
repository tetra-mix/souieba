/**
 * 初期設定（onboarding）・AI ホストの永続指示・共有の条件（policy）を、Remote MCP と Web を通して確かめる。
 */
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { analysisRecords, deliveries, groups, hostPersistence, invites, onboardingOperations, onboardingSessions, projects, shareSettings, sharedContexts } from "../src/db/schema.ts";
import { SERVER_INSTRUCTIONS } from "../src/mcp/server.ts";
import { DAY_MS, HOUR_MS } from "../src/lib/time.ts";
import { runRetention } from "../src/retention.ts";
import { renderInstruction } from "../src/services/instructions.ts";
import { CUSTOM_EXCLUSIONS_MAX_CHARS, EXCLUDABLE_DOMAINS } from "../src/services/policy-types.ts";
import { ALL, harness } from "./support/harness.ts";

type H = ReturnType<typeof harness>;
type User = Awaited<ReturnType<H["signup"]>>;
type Host = Awaited<ReturnType<H["connectHost"]>>;

let seq = 0;
const key = () => `onb_${String(++seq).padStart(8, "0")}`;
const start = async (host: Host, args: object = {}) => {
  const r = await host.tool("souieba_onboarding_start", { ...args });
  expect(r.ok, JSON.stringify(r.error)).toBe(true);
  return r.data;
};
const submit = (host: Host, v: any, optionId: string, extra: object = {}) =>
  host.tool("souieba_onboarding_submit", { sessionId: v.sessionId, stepId: v.step.id, revision: v.revision, optionId, idempotencyKey: key(), ...extra });
/** 選択肢を順に選ぶ。[optionId, customValue] でも書ける */
async function walk(host: Host, v: any, ...choices: (string | [string, string])[]) {
  for (const c of choices) {
    const [optionId, customValue] = Array.isArray(c) ? c : [c, undefined];
    const r = await submit(host, v, optionId, customValue ? { customValue } : {});
    expect(r.ok, `${v.step.id} ${optionId}: ${JSON.stringify(r.error)}`).toBe(true);
    v = r.data;
  }
  return v;
}
const web = async (u: User, name: string, args: object = {}) => (await u.api("POST", "/api/app/call", { name, arguments: args })).body;
const codeOf = (url: string) => new URL(url).hash.slice(1);
const send = (host: Host, text: string, extra: object = {}) =>
  host.tool("souieba_context_create", { text, classification: "progress", idempotencyKey: key(), ...extra });
const count = (h: H, table: any) => h.db.select().from(table).all().length;

/** 新しいグループを作った A と、招待リンクから登録した B（まだ参加していない） */
async function groupOfTwo(h: H, exclusion: string | [string, string] = "no_additional_exclusions", preset = "everyday") {
  const a = await h.signup("あおい");
  const hostA = await h.connectHost(a);
  const done = await walk(hostA, await start(hostA), ["activity", "研究室"], preset, exclusion, "confirm", "later");
  const b = await h.signup("ぶんた", codeOf(done.inviteUrl));
  const hostB = await h.connectHost(b);
  return { a, b, hostA, hostB, done };
}
const policyOf = async (host: Host) => (await host.tool("souieba_context_get")).data.policy;

describe("初期設定", () => {
  it("招待されていない人は、グループを作って共有を始め、招待リンクを受け取れる。確定するまで何も作らない", async () => {
    const h = harness();
    const a = await h.signup("あおい");
    const host = await h.connectHost(a, { ui: false });
    let v = await start(host);
    expect(v).toMatchObject({ flow: "new_group", status: "in_progress", revision: 0, step: { id: "create_group", current: 1, total: 5, canGoBack: false } });
    expect(v.step.options.map((o: any) => o.id)).toEqual(["friends", "activity", "family"]);
    v = await walk(host, v, ["activity", "ロボット研究会"], "everyday", ["exclude_work", "未公開の研究の内容\n 家族の  話題 "]);
    expect(v.step.id).toBe("review");
    expect(JSON.stringify(v.step.summary)).toContain("ロボット研究会");
    expect(JSON.stringify(v.step.summary)).toContain("未公開の研究の内容");
    expect([count(h, groups), count(h, projects), count(h, shareSettings), count(h, invites)]).toEqual([0, 0, 0, 0]);

    v = await walk(host, v, "confirm");
    expect(v).toMatchObject({ status: "sharing_configured", persistenceStatus: "pending", step: { id: "host_persistence" } });
    expect(v.inviteUrl).toMatch(/\/invite#inv_/);
    // 招待リンクはそのまま保存しない
    expect(h.db.select().from(onboardingSessions).get()!.result).not.toContain(codeOf(v.inviteUrl));
    const policy = await host.tool("souieba_policy_get");
    expect(policy.data[0].settings.rules).toMatchObject({
      enabled: true,
      classifications: ["progress", "method", "result", "life"],
      deniedDomains: ["work"],
      customExclusions: ["未公開の研究の内容", "家族の 話題"],
      allowSensitive: false,
    });
    const preview = await h.browser().api("POST", "/api/invites/preview", { code: codeOf(v.inviteUrl) });
    expect(preview.body.data.group.name).toBe("ロボット研究会");
  });

  it("グループへの招待で登録した人は、グループを作らず、選ばずに参加して共有を始められる", async () => {
    const h = harness();
    const { a, hostA, hostB } = await groupOfTwo(h);
    let v = await start(hostB);
    expect(v).toMatchObject({ flow: "invited", step: { id: "select_sharing_scope" } });
    v = await walk(hostB, v, "activities", "exclude_work");
    expect(v.step.summary[0]).toMatchObject({ label: "参加して共有する相手", value: expect.stringContaining("研究室") });
    // 確認の画面までは、参加もしていない
    expect((await web(a, "souieba_app_snapshot")).data.groups[0].members).toHaveLength(1);
    v = await walk(hostB, v, "confirm");
    expect(v.inviteUrl).toBeUndefined();
    expect((await web(a, "souieba_app_snapshot")).data.groups[0].members).toHaveLength(2);
    expect(count(h, groups)).toBe(1);

    const p = await policyOf(hostB);
    expect((await send(hostB, "新しいロボットの機構を試作し始めた", { domain: "hobby", policyRevision: p.revision })).data.deliveredTo).toBe(1);
    expect((await hostA.tool("souieba_context_get")).data.context).toContain("ロボットの機構");
  });

  it("参加と共有は別に決められる。参加だけなら、近況を受け取り、自分の近況は共有しない", async () => {
    const h = harness();
    const { b, hostA, hostB } = await groupOfTwo(h);
    const v = await walk(hostB, await start(hostB), "everyday", "no_additional_exclusions", "join_only");
    expect(v).toMatchObject({ status: "completed", step: { title: "参加しました" } });
    expect(v.persistence).toBeUndefined();
    expect((await web(b, "souieba_app_snapshot")).data).toMatchObject({ groups: [{ name: "研究室" }], projects: [] });
    expect((await send(hostA, "試作機が動いた")).data.deliveredTo).toBe(1);
    expect((await hostB.tool("souieba_context_get")).data.context).toContain("試作機");
    // あとから共有を始めるときは、参加済みのグループが共有先になる（参加し直さない）
    const again = await start(hostB);
    expect(again).toMatchObject({ flow: "existing_group", step: { id: "select_sharing_scope" } });
  });

  it("フレンドの招待で登録した人は、招待した人が共有先になる", async () => {
    const h = harness();
    const a = await h.signup("あおい");
    const inv = await web(a, "souieba_friend_request", { invite: true });
    const b = await h.signup("ぶんた", codeOf(inv.data.url));
    const hostB = await h.connectHost(b);
    const v = await start(hostB);
    expect(v.flow).toBe("invited");
    await walk(hostB, v, "everyday", "no_additional_exclusions", "confirm");
    expect((await web(a, "souieba_app_snapshot")).data.connections).toMatchObject([{ displayName: "ぶんた", status: "accepted" }]);
    expect((await send(hostB, "紅葉を見に行った", { classification: "life" })).data.deliveredTo).toBe(1);
  });

  it("候補が複数なら選んでもらい、確認の画面から共有先を変えられる。途中で招待が消えても続けられる", async () => {
    const h = harness();
    const a = await h.signup("あおい");
    const g1 = (await web(a, "souieba_group_manage", { action: "create", name: "研究室" })).data.groupId;
    await web(a, "souieba_group_manage", { action: "create", name: "サークル" });
    const host = await h.connectHost(a);
    let v = await start(host);
    expect(v.step.id).toBe("select_group");
    expect(v.step.options.map((o: any) => o.label).sort()).toEqual(["グループ「サークル」", "グループ「研究室」", "新しいグループを作る"]);
    v = await walk(host, v, `group:${g1}`, "everyday", "no_additional_exclusions", "change_destination");
    expect(v.step.id).toBe("select_group");
    // 答え済みの画面は聞き直さない
    v = await walk(host, v, `group:${g1}`);
    expect(v.step.id).toBe("review");
    await web(a, "souieba_group_manage", { action: "leave", groupId: g1 });
    v = await start(host);
    expect(v.step.options.map((o: any) => o.id)).toEqual(["change_destination"]);
    expect((await submit(host, v, "confirm")).error.code).toBe("invalid_option");
    v = await walk(host, v, "change_destination", "new", "family");
    expect(v.step.id).toBe("review");
  });

  it("確定の再送ではグループも招待も重複しない。同じキーで別の回答・古い revision・ない選択肢は断る", async () => {
    const h = harness();
    const host = await h.connectHost(await h.signup("あおい"));
    const first = await start(host);
    const v = await walk(host, first, "friends", "everyday", "no_additional_exclusions");
    const args = { sessionId: v.sessionId, stepId: "review", revision: v.revision, optionId: "confirm", idempotencyKey: key() };
    // 同時に2回届いても、1回だけ適用する
    const [r1, r2] = await Promise.all([host.tool("souieba_onboarding_submit", args), host.tool("souieba_onboarding_submit", args)]);
    const r3 = await host.tool("souieba_onboarding_submit", args);
    expect(r1.data.inviteUrl).toBeDefined();
    expect([r2.data.inviteUrl, r3.data.inviteUrl]).toEqual([r1.data.inviteUrl, r1.data.inviteUrl]);
    expect([count(h, groups), count(h, invites), count(h, projects)]).toEqual([1, 1, 1]);
    expect((await host.tool("souieba_onboarding_submit", { ...args, optionId: "change_destination" })).error.code).toBe("idempotency_mismatch");
    const stale = await host.tool("souieba_onboarding_submit", { ...args, idempotencyKey: key() });
    expect(stale.error).toMatchObject({ code: "onboarding_conflict", details: { stepId: "host_persistence" } });
    expect((await submit(host, r1.data, "nope")).error.code).toBe("invalid_option");
    expect((await submit(host, r1.data, "later", { customValue: "母の病気" })).error.code).toBe("invalid_arguments");
  });

  it("別のチャットから続きを再開でき、確定するまでは前の画面に戻れる", async () => {
    const h = harness();
    const host = await h.connectHost(await h.signup("あおい"));
    let v = await walk(host, await start(host), "friends", "activities");
    expect(await start(host)).toEqual(v);
    const back = await host.tool("souieba_onboarding_back", { sessionId: v.sessionId, revision: v.revision });
    expect(back.data).toMatchObject({ step: { id: "select_sharing_scope" }, revision: v.revision + 1 });
    expect((await host.tool("souieba_onboarding_back", { sessionId: v.sessionId, revision: v.revision })).error.code).toBe("onboarding_conflict");
    v = await walk(host, back.data, "everyday", "no_additional_exclusions", "confirm");
    expect(v.step.canGoBack).toBe(false);
    expect((await host.tool("souieba_onboarding_back", { sessionId: v.sessionId, revision: v.revision })).error.code).toBe("cannot_go_back");
  });

  it("他人の・別の接続の session は操作できず、期限が切れたら始め直す", async () => {
    const h = harness();
    const a = await h.signup("あおい");
    const host = await h.connectHost(a);
    const v = await start(host);
    const other = await h.connectHost(await h.signup("ぶんた"));
    const second = await h.connectHost(a);
    for (const x of [other, second]) expect((await submit(x, v, "friends")).error.code).toBe("not_found");
    h.clock.advance(DAY_MS + 1);
    expect((await submit(host, v, "friends")).error.code).toBe("onboarding_expired");
    expect((await start(host)).sessionId).not.toBe(v.sessionId);
    runRetention(h.db, new Date(h.clock.now.getTime() + 2 * DAY_MS));
    expect([count(h, onboardingSessions), count(h, onboardingOperations)]).toEqual([0, 0]);
  });

  it("グループの作成・招待への参加には connections:write が要り、足りなければ何も変えない", async () => {
    const h = harness();
    const a = await h.signup("あおい");
    const host = await h.connectHost(a, { scopes: ALL.filter((s) => s !== "connections:write") });
    const v = await walk(host, await start(host), "friends", "everyday", "no_additional_exclusions");
    const r = await submit(host, v, "confirm");
    expect(r.status).toBe(403);
    expect([count(h, groups), count(h, projects), count(h, shareSettings)]).toEqual([0, 0, 0]);
  });

  it("設定済みの人には、グループも共有範囲も聞き直さず、この AI の永続指示だけを案内する。やり直しても今の共有先と除外は消えない", async () => {
    const h = harness();
    const { a, hostA } = await groupOfTwo(h, ["exclude_work", "卒論の結果"]);
    const before = (await hostA.tool("souieba_policy_get")).data[0].settings.rules;
    const second = await h.connectHost(a);
    let v = await start(second);
    expect(v).toMatchObject({ flow: "existing_user", status: "sharing_configured", step: { id: "host_persistence", current: 1, total: 1 } });
    v = await walk(second, v, "later");
    expect((await second.tool("souieba_policy_get")).data[0].settings.rules).toEqual(before);

    v = await start(second, { restart: true });
    v = await walk(second, v, "public_results", "no_additional_exclusions");
    expect(JSON.stringify(v.step.summary)).toContain("これまでの共有先");
    await walk(second, v, "confirm");
    const after = (await second.tool("souieba_policy_get")).data[0].settings.rules;
    expect(after).toMatchObject({ targets: before.targets, classifications: ["result"], publicResultsOnly: true, customExclusions: ["卒論の結果"] });
    expect(after.deniedDomains).toBeUndefined();
  });

  it("途中のまま、別の AI で設定が済んだら、古い確定では上書きしない", async () => {
    const h = harness();
    const a = await h.signup("あおい");
    const [x, y] = [await h.connectHost(a), await h.connectHost(a)];
    const vx = await walk(x, await start(x), "friends", "everyday", "no_additional_exclusions");
    await walk(y, await start(y), "family", "public_results", "exclude_work", "confirm");
    expect((await submit(x, vx, "confirm")).error.code).toBe("onboarding_conflict");
    expect(count(h, groups)).toBe(1);
    expect((await start(x)).flow).toBe("existing_user");
  });

  it("Web からも同じ流れで設定できる（AI への保存は、文を見せるだけ）", async () => {
    const h = harness();
    const a = await h.signup("あおい");
    let v = (await web(a, "souieba_onboarding_start")).data;
    expect(v.step.total).toBe(4);
    for (const optionId of ["friends", "everyday", "exclude_work", "confirm"]) {
      const r = await web(a, "souieba_onboarding_submit", { sessionId: v.sessionId, stepId: v.step.id, revision: v.revision, optionId, idempotencyKey: key() });
      expect(r.ok, JSON.stringify(r)).toBe(true);
      v = r.data;
    }
    expect(v).toMatchObject({ status: "completed", step: { id: "completed" }, inviteUrl: expect.any(String) });
    expect(v.persistence.instruction).toContain("Souieba");
    expect(count(h, hostPersistence)).toBe(0);
  });

  it("テキストだけのホストには、番号つきの選択肢と、次に渡す値を文で返す", async () => {
    const h = harness();
    const host = await h.connectHost(await h.signup("あおい"), { ui: false });
    const r = await host.tool("souieba_onboarding_start");
    expect(r.text).toContain("1. 友人");
    expect(r.text).toContain("optionId: friends");
    expect(r.text).toContain(`sessionId: ${r.data.sessionId} / stepId: create_group / revision: 0`);
    expect(r.text).not.toMatch(/プロジェクト|binding|Policy/i);
  });
});

describe("AI ホストの永続指示", () => {
  it("選んだだけでは保存済みと扱わず、報告を受けて接続ごとに記録する。条件が変わったら更新を案内する", async () => {
    const h = harness();
    const { a, hostA } = await groupOfTwo(h);
    const other = await h.connectHost(a);
    let v = await walk(other, await start(other), "remember");
    expect(v).toMatchObject({ status: "completed", persistenceStatus: "pending", step: { description: "新しいチャットでの自動利用は未確認です。" } });
    const got = await other.tool("souieba_instructions_get");
    expect(got.data).toMatchObject({ currentStatus: "pending", updateRequired: false, persistence: v.persistence });
    const report = { instructionVersion: v.persistence.version, policyRevision: v.persistence.policyRevision };
    const unverified = await other.tool("souieba_host_persistence_report", { ...report, status: "unverified", method: "memory" });
    expect(unverified.text).toContain("未確認");
    expect((await other.tool("souieba_host_persistence_report", { ...report, status: "host_reported", method: "memory" })).data).toEqual({ status: "host_reported", method: "memory", updateRequired: false });
    v = await start(other);
    expect(v).toMatchObject({ status: "completed", step: { title: "設定が終わりました" } });
    // もう一方の AI の状態は変わらない
    expect((await hostA.tool("souieba_instructions_get")).data.currentStatus).toBe("skipped");
    expect((await start(await h.connectHost(a))).flow).toBe("additional_host");

    const { scope, rules, revision } = (await other.tool("souieba_policy_get")).data[0].settings;
    // 届ける相手だけの変更では、更新を求めない
    await other.tool("souieba_policy_set", { scope, rules: { ...rules, enabled: false }, baseRevision: revision });
    expect((await other.tool("souieba_instructions_get")).data.updateRequired).toBe(false);
    await other.tool("souieba_policy_set", { scope, rules: { ...rules, customExclusions: ["家族の話題"] }, baseRevision: revision + 1 });
    const updated = (await other.tool("souieba_instructions_get")).data;
    expect(updated.updateRequired).toBe(true);
    expect(updated.persistence.instruction).toContain("家族の話題");
    // 案内は一度だけ
    expect((await other.tool("souieba_context_get")).data.notice).toContain("更新");
    expect((await other.tool("souieba_context_get")).data.notice).toBeUndefined();
    expect((await other.tool("souieba_host_persistence_report", { instructionVersion: 1, policyRevision: 9999, status: "host_reported" })).error.code).toBe("invalid_revision");
  });

  it("前からの利用者の新しい接続には、設定してよいかを聞くよう一度だけ案内する。初期設定前の人には案内しない", async () => {
    const h = harness();
    const fresh = await h.connectHost(await h.signup("ちひろ"));
    const none = await fresh.tool("souieba_context_get");
    expect([none.data.notice, none.data.policy]).toEqual([undefined, undefined]);
    expect((await fresh.tool("souieba_instructions_get")).error.code).toBe("no_default_project");
    expect((await send(fresh, "散歩をした")).error).toMatchObject({ code: "no_default_project", message: expect.stringContaining("souieba_onboarding_start") });

    const { a } = await groupOfTwo(h);
    const host = await h.connectHost(a);
    expect((await host.tool("souieba_context_get")).data.notice).toContain("souieba_onboarding_start");
    expect((await host.tool("souieba_context_get")).data.notice).toBeUndefined();
  });

  it("接続を取り消すと、その接続の状態と途中の初期設定は消える", async () => {
    const h = harness();
    const { a } = await groupOfTwo(h);
    const { agentConnections } = (await web(a, "souieba_app_history")).data;
    expect(count(h, hostPersistence)).toBe(1);
    expect((await a.api("DELETE", `/api/me/agent-connections/${agentConnections[0].connectionId}`)).status).toBe(200);
    expect([count(h, hostPersistence), h.db.select().from(onboardingSessions).where(eq(onboardingSessions.personId, a.personId)).all().length]).toEqual([0, 0]);
  });

  it("指示の文は、除外を最大まで入れても ChatGPT のカスタム指示（1500字）に収まり、ID や秘密を含まない", () => {
    const text = renderInstruction({
      enabled: true,
      targets: { groups: ["grp_AAAAAAAAAAAA"], persons: [] },
      excludes: [],
      classifications: ["progress", "method", "result", "life"],
      allowSensitive: false,
      deniedDomains: [...EXCLUDABLE_DOMAINS],
      customExclusions: ["あ".repeat(CUSTOM_EXCLUSIONS_MAX_CHARS)],
    });
    expect(text.length).toBeLessThan(1500);
    expect(text).not.toContain("grp_");
    // Claude Code は長い instructions を途中で切る
    expect(SERVER_INSTRUCTIONS.length).toBeLessThan(2000);
  });
});

describe("共有の条件（policy）", () => {
  it("除外した領域・混ざった話・領域が分からない近況は届けず、本文も残さない", async () => {
    const h = harness();
    const { a, hostA, hostB } = await groupOfTwo(h, "exclude_work");
    await walk(hostB, await start(hostB), "everyday", "no_additional_exclusions", "join_only");
    await a.api("PATCH", "/api/me", { improvementOptIn: true });
    const { revision, deniedDomains } = await policyOf(hostA);
    expect(deniedDomains).toEqual(["work", "mixed", "unknown"]);
    for (const domain of ["work", "mixed", "unknown", undefined]) {
      const r = await send(hostA, "取引先との打ち合わせが終わった", { policyRevision: revision, ...(domain ? { domain } : {}) });
      expect(r.data, String(domain)).toMatchObject({ contextId: null, deliveredTo: 0, reason: "domain_excluded" });
    }
    expect([count(h, sharedContexts), count(h, deliveries)]).toEqual([0, 0]);
    expect(h.db.select().from(analysisRecords).all().map((r) => [r.outcome, r.body])).toEqual(Array(4).fill(["not_shared", null]));
    expect((await send(hostA, "新しいギターを買った", { policyRevision: revision, domain: "hobby", classification: "life" })).data.deliveredTo).toBe(1);
  });

  it("古い・抜けた policyRevision は policy_stale で断り、今の条件を返す。除外のない人の古いホストはそのまま送れる", async () => {
    const h = harness();
    const { hostA, hostB } = await groupOfTwo(h);
    await walk(hostB, await start(hostB), "everyday", "no_additional_exclusions", "join_only");
    expect((await send(hostA, "条件を知らないホストからの近況")).data.deliveredTo).toBe(1);
    const old = (await policyOf(hostA)).revision;
    const { scope, rules, revision } = (await hostA.tool("souieba_policy_get")).data[0].settings;
    await hostA.tool("souieba_policy_set", { scope, rules: { ...rules, customExclusions: ["研究の結果"] }, baseRevision: revision });
    for (const extra of [{ policyRevision: old }, {}]) {
      const r = await send(hostA, "研究の結果が出た", extra);
      expect(r.error).toMatchObject({ code: "policy_stale", details: { policy: { customExclusions: ["研究の結果"] } } });
    }
    expect(h.db.select().from(sharedContexts).all().map((c) => c.body)).toEqual(["条件を知らないホストからの近況"]);
    const now = await policyOf(hostA);
    expect(now.revision).toBeGreaterThan(old);
    expect((await send(hostA, "散歩で新しい道を見つけた", { policyRevision: now.revision, classification: "life" })).data.deliveredTo).toBe(1);
  });

  it("送ったあとに除外を足すと、まだ渡していない近況は届かない", async () => {
    const h = harness();
    const { hostA, hostB } = await groupOfTwo(h);
    await walk(hostB, await start(hostB), "everyday", "no_additional_exclusions", "join_only");
    const change = async (patch: object) => {
      const { scope, rules, revision } = (await hostA.tool("souieba_policy_get")).data[0].settings;
      expect((await hostA.tool("souieba_policy_set", { scope, rules: { ...rules, ...patch }, baseRevision: revision })).ok).toBe(true);
    };
    // 領域の除外: 取得のときに確かめ直す
    await send(hostA, "仕事の山を越えた", { domain: "work" });
    await send(hostA, "ギターの練習を始めた", { domain: "hobby" });
    await change({ deniedDomains: ["work"] });
    const got = await hostB.tool("souieba_context_get");
    expect(got.data.context).toContain("ギター");
    await hostB.tool("souieba_context_ack", { deliveryId: got.data.deliveryId });
    // 言葉の除外: サーバは当たるかを判定できないので、渡していないものを取り消す
    const rev = (await policyOf(hostA)).revision;
    await send(hostA, "家族で旅行に行った", { domain: "hobby", policyRevision: rev });
    await change({ customExclusions: ["家族の話題"] });
    expect((await hostB.tool("souieba_context_get")).data.context).toBeNull();
  });

  it("公開した成果だけの設定では、公開済みと確かめた成果だけが届く", async () => {
    const h = harness();
    const { hostA, hostB } = await groupOfTwo(h, "no_additional_exclusions", "public_results");
    await walk(hostB, await start(hostB), "everyday", "no_additional_exclusions", "join_only");
    const policyRevision = (await policyOf(hostA)).revision;
    expect((await send(hostA, "実験が進んだ", { policyRevision })).data.reason).toBe("content_not_allowed");
    expect((await send(hostA, "論文を書き終えた", { policyRevision, classification: "result" })).data.reason).toBe("not_public_result");
    expect((await send(hostA, "論文が公開された", { policyRevision, classification: "result", publicResult: true })).data.deliveredTo).toBe(1);
  });

  it("除外の項目を知らないホストが rules を丸ごと保存しても、除外は消えない。消すにははっきり空を渡す", async () => {
    const h = harness();
    const { hostA } = await groupOfTwo(h, ["exclude_work", "家族の話題"]);
    const read = async () => (await hostA.tool("souieba_policy_get")).data[0].settings;
    const s = await read();
    const { deniedDomains: _d, customExclusions: _c, ...legacy } = s.rules;
    await hostA.tool("souieba_policy_set", { scope: s.scope, rules: legacy, baseRevision: s.revision });
    expect((await read()).rules).toEqual(s.rules);
    const r = await hostA.tool("souieba_policy_set", { scope: s.scope, rules: { ...legacy, deniedDomains: [], customExclusions: [] }, baseRevision: s.revision + 1 });
    expect(r.data.diff).toMatchObject({ expands: true, relaxingExclusions: true });
    expect((await read()).rules).toEqual(legacy);
    const bad = await hostA.tool("souieba_policy_set", { scope: s.scope, rules: { ...legacy, customExclusions: ["aoi@example.com のこと"] }, baseRevision: s.revision + 2 });
    expect(bad.error.code).toBe("invalid_settings");
  });

  it("条件の番号は、会話の設定を消す・既定を変えるときも、前の条件と重ならない", async () => {
    const h = harness();
    const { hostA } = await groupOfTwo(h, "exclude_work");
    const { scope: project, rules } = (await hostA.tool("souieba_policy_get")).data[0].settings;
    const { bindingId, policy: p1 } = (await hostA.tool("souieba_project_bind", { projectId: project.id })).data;
    const scope = { type: "thread", id: bindingId };
    await hostA.tool("souieba_policy_set", { scope, rules: { ...rules, deniedDomains: ["research"] }, baseRevision: 0 });
    const p2 = (await hostA.tool("souieba_policy_get", { bindingId })).data.policy;
    expect(p2.deniedDomains).toEqual(["research", "mixed", "unknown"]);
    expect(p2.revision).not.toBe(p1.revision);
    await hostA.tool("souieba_policy_set", { scope, rules: null, baseRevision: 1 });
    expect((await send(hostA, "本を読んだ", { bindingId, domain: "hobby", policyRevision: p2.revision })).error.code).toBe("policy_stale");
  });

  it("会話が変わって idempotencyKey が違っても、少し前に届けた同じ文は届け直さない", async () => {
    const h = harness();
    const { a, hostA, hostB } = await groupOfTwo(h);
    // まだ届く人がいないうちの送信は、重複と数えない
    expect((await send(hostA, "試作機が 動いた")).data.reason).toBe("no_recipients");
    await walk(hostB, await start(hostB), "everyday", "no_additional_exclusions", "join_only");
    const first = await send(hostA, "試作機が  動いた");
    expect(first.data.deliveredTo).toBe(1);
    const newChat = await h.connectHost(a);
    expect((await send(newChat, "試作機が 動いた")).data).toMatchObject({ contextId: first.data.contextId, duplicate: true, reason: "duplicate_text" });
    expect(count(h, deliveries)).toBe(1);
    h.clock.advance(7 * HOUR_MS);
    expect((await send(newChat, "試作機が 動いた")).data.deliveredTo).toBe(1);
  });

  it("受け取るだけの接続には、共有の条件（除外）を見せない", async () => {
    const h = harness();
    const { a } = await groupOfTwo(h, ["exclude_work", "家族の話題"]);
    const reader = await h.connectHost(a, { scopes: ["context:read"] });
    const r = await reader.tool("souieba_context_get");
    expect(r.ok).toBe(true);
    expect(r.text).not.toContain("家族の話題");
    expect(r.data.policy).toBeUndefined();
  });
});
