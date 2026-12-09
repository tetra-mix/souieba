/**
 * 設定画面（apps/web/src/settings）が呼ぶツールを、画面と同じ引数の形で、Web（/api/app/call）と
 * AI ホストの中の設定画面（MCP Apps）の両方から呼べることを確かめる。
 * 設定画面はモデル向けと同じツールで操作し、画面だけが要るもの（内容・差分・履歴）だけが app 専用。
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { TOOLS, TOOL_MAP } from "../src/mcp/tools.ts";
import { harness } from "./support/harness.ts";

const SETTINGS_DIR = join(import.meta.dirname, "../../web/src");

/** 画面のソースから、t.call("souieba_…") で呼んでいるツールの名前を集める */
function toolsCalledByUi(): string[] {
  const names = new Set<string>();
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.tsx?$/.test(e.name)) {
        for (const m of readFileSync(p, "utf8").matchAll(/call(?:<[^(]*?>)?\("(souieba_[a-z_]+)"/g)) names.add(m[1]!);
      }
    }
  };
  walk(SETTINGS_DIR);
  return [...names].sort();
}

describe("設定画面が呼ぶツール", () => {
  it("画面が呼ぶツールはすべてあり、設定画面（app）から呼べる", () => {
    const called = toolsCalledByUi();
    expect(called.length).toBeGreaterThan(10);
    for (const name of called) {
      const tool = TOOL_MAP.get(name);
      expect(tool, name).toBeDefined();
      expect(tool!.visibility, name).toContain("app");
    }
  });

  it("app 専用は、画面の内容・保存前の差分・履歴だけ（操作はモデル向けと同じツール）", () => {
    const appOnly = TOOLS.filter((t) => !t.visibility.includes("model")).map((t) => t.name).sort();
    expect(appOnly).toEqual(["souieba_app_history", "souieba_app_preview", "souieba_app_snapshot"]);
  });

  it("Web の設定画面から、モデルだけのツール（近況の送信・紐づけ）は呼べない", async () => {
    const h = harness();
    const a = await h.signup("あおい");
    for (const name of ["souieba_context_create", "souieba_project_bind"]) {
      const r = await a.api("POST", "/api/app/call", { name, arguments: {} });
      expect(r.status, name).toBe(404);
    }
  });
});

describe("設定画面の操作（画面と同じ引数で）", () => {
  it("Web: プロジェクト・共有設定・フレンド・グループ・招待をひととおり操作できる", async () => {
    const h = harness();
    const a = await h.signup("あおい");
    const b = await h.signup("ぶんた");
    const call = async (u: typeof a, name: string, args: Record<string, unknown> = {}) => {
      const r = await u.api("POST", "/api/app/call", { name, arguments: args });
      expect(r.status, `${name} ${JSON.stringify(r.body)}`).toBe(200);
      return r.body.data;
    };
    const snap = (u: typeof a) => call(u, "souieba_app_snapshot");

    // フレンド（InviteCard → 招待リンク、FriendsPanel → 申請・承認・解除・ブロック）
    const link = await call(a, "souieba_friend_request", { invite: true });
    expect(link.url).toContain("/invite#");
    expect((await snap(a)).invites).toHaveLength(1);
    await call(a, "souieba_invite_revoke", { inviteId: link.inviteId });
    expect((await snap(a)).invites).toHaveLength(0);
    const bHandle = (await snap(b)).me.handle;
    const { person } = await call(a, "souieba_people_find", { handle: bHandle });
    expect((await call(a, "souieba_friend_request", { personId: person.personId })).status).toBe("pending");
    await call(b, "souieba_friend_respond", { personId: a.personId, response: "accept" });
    expect((await snap(a)).connections.map((c: any) => c.status)).toEqual(["accepted"]);

    // プロジェクト（ProjectsPanel → 作成・名前の変更・共有設定の保存・削除、ScopeEditor → 差分と保存）
    await call(a, "souieba_project_manage", { action: "create", name: "個人開発" });
    const projectId = (await snap(a)).projects[0].projectId;
    await call(a, "souieba_project_manage", { action: "rename", projectId, name: "卒論" });
    expect((await snap(a)).projects[0].name).toBe("卒論");
    const rules = { enabled: true, targets: { groups: [], persons: [b.personId] }, excludes: [], classifications: ["progress"], allowSensitive: false };
    const scope = { type: "project", id: projectId };
    const preview = await call(a, "souieba_app_preview", { scope, rules });
    expect(preview.expands).toBe(true);
    expect(preview.recipients.map((r: any) => r.displayName)).toEqual(["ぶんた"]);
    const saved = await call(a, "souieba_policy_set", { scope, rules, baseRevision: 0 });
    expect(saved.applied).toBe(true);
    expect((await snap(a)).projects[0].settings.effective.recipients.map((r: any) => r.displayName)).toEqual(["ぶんた"]);

    // グループ（GroupsPanel → 作成・名前・招待・参加・ロール・方針・ミュート・外す・退出）
    const { groupId } = await call(a, "souieba_group_manage", { action: "create", name: "研究室" });
    await call(a, "souieba_group_manage", { action: "rename", groupId, name: "研究室A" });
    const groupLink = await call(a, "souieba_group_invite", { groupId });
    expect(groupLink.maxUses).toBe(10);
    await call(a, "souieba_invite_revoke", { inviteId: groupLink.inviteId });
    await call(a, "souieba_group_invite", { groupId, friend: b.personId });
    const [incoming] = (await snap(b)).groupInvites;
    expect(incoming.group.name).toBe("研究室A");
    expect((await call(b, "souieba_group_invite_respond", { inviteId: incoming.inviteId, accept: true })).joined).toBe(true);
    await call(a, "souieba_group_manage", { action: "set_role", groupId, person: b.personId, role: "admin" });
    await call(a, "souieba_group_manage", { action: "set_role", groupId, person: b.personId, role: "member" });
    await call(a, "souieba_group_manage", { action: "set_policy", groupId, deniedClassifications: ["result"] });
    await call(b, "souieba_group_manage", { groupId, action: "mute" });
    const mine = (await snap(b)).groups[0];
    expect(mine).toMatchObject({ name: "研究室A", role: "member", muted: true, deniedClassifications: ["result"] });
    await call(a, "souieba_group_manage", { action: "remove_member", groupId, person: b.personId });
    expect((await snap(b)).groups).toHaveLength(0);
    await call(a, "souieba_group_manage", { action: "leave", groupId });
    expect((await snap(a)).groups).toHaveLength(0);

    // 履歴（HistoryPanel）
    expect(await call(a, "souieba_app_history")).toMatchObject({ contexts: [], agentConnections: [] });

    // フレンドの解除とブロック（FriendsPanel）
    await call(a, "souieba_friend_respond", { personId: b.personId, response: "remove" });
    await call(a, "souieba_friend_respond", { personId: b.personId, response: "block" });
    expect((await snap(a)).connections.map((c: any) => c.status)).toEqual(["blocked"]);

    await call(a, "souieba_project_manage", { action: "delete", projectId });
    expect((await snap(a)).projects).toHaveLength(0);
  });

  it("AI ホストの中の設定画面（MCP Apps）からも、同じツールで操作できる", async () => {
    const h = harness();
    const a = await h.signup("あおい");
    const host = await h.connectHost(a, { ui: true });
    const names = (await host.rpc("tools/list")).body.result.tools.map((t: any) => t.name);
    for (const name of toolsCalledByUi()) expect(names, name).toContain(name);
    const created = await host.tool("souieba_project_manage", { action: "create", name: "個人開発" });
    expect(created.ok).toBe(true);
    const projectId = created.data.projectId;
    const rules = { enabled: false, targets: { groups: [], persons: [] }, excludes: [], classifications: ["progress", "method"], allowSensitive: false };
    expect((await host.tool("souieba_policy_set", { scope: { type: "project", id: projectId }, rules, baseRevision: 0 })).data.applied).toBe(true);
    const snap = await host.tool("souieba_app_snapshot");
    expect(snap.data.projects[0].settings.effective.contents.map((c: any) => c.classification)).toEqual(["progress", "method"]);
  });
});
