/**
 * 共有の設定画面。Web（/settings）と MCP Apps（AI ホストの中の iframe）で同じ画面を使い、
 * サーバとのやりとりだけ Transport で切り替える。
 * 共有範囲を広げる変更は、保存前に差分（新しく届く人・内容）を見せ、確認待ちを本人が確定したときだけ反映する。
 */
import { Tabs } from "@base-ui/react/tabs";
import { Form } from "@base-ui/react/form";
import { Fieldset } from "@base-ui/react/fieldset";
import { type ReactNode, createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Badge, Button, Card, CheckboxField, ConfirmButton, ErrorNotice, Loading, Notice, SwitchField, TextField, formatDate } from "../ui/kit.tsx";
import type { Classification, History, Preview, SaveResult, ScopeView, SettingsScope, ShareRules, Snapshot, Transport } from "./types.ts";

type Ctx = { t: Transport; snap: Snapshot; refresh: () => Promise<void> };
const SettingsContext = createContext<Ctx | null>(null);
const useSettings = () => useContext(SettingsContext)!;

/** 操作を1つ走らせ、終わったら全体を読み直す。エラーと送信中の状態を持つ */
function useAction() {
  const { refresh } = useSettings();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const run = useCallback(
    async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
      setBusy(true);
      setError(null);
      try {
        const r = await fn();
        await refresh();
        return r;
      } catch (e) {
        setError(e);
        return undefined;
      } finally {
        setBusy(false);
      }
    },
    [refresh],
  );
  return { busy, error, run, setError };
}

export function SettingsApp({ transport, headingLevel = 1 }: { transport: Transport; headingLevel?: 1 | 2 }) {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [tab, setTab] = useState("projects");
  const refresh = useCallback(async () => {
    try {
      setSnap(await transport.call<Snapshot>("souieba_app_snapshot"));
      setError(null);
    } catch (e) {
      setError(e);
    }
  }, [transport]);
  useEffect(() => {
    void refresh();
  }, [refresh]);

  const H = headingLevel === 1 ? "h1" : "h2";
  if (!snap) return error ? <ErrorNotice error={error} /> : <Loading />;
  const incoming = snap.connections.filter((c) => c.status === "pending" && c.direction === "incoming").length;

  return (
    <SettingsContext.Provider value={{ t: transport, snap, refresh }}>
      <div className="flex flex-col gap-6">
        <div>
          <H className="m-0 text-2xl font-bold tracking-tight">共有の設定</H>
          <p className="m-0 mt-1 text-[15px] text-muted">何もしなければ、だれにも共有されません。プロジェクトごとに、届ける相手と内容を選びます。</p>
          {transport.kind === "mcp-app" && (
            <button type="button" className="mt-2 min-h-11 cursor-pointer font-semibold text-accent underline underline-offset-4" onClick={() => transport.openLink(snap.webUrl)}>
              ブラウザで開く
            </button>
          )}
        </div>
        <ErrorNotice error={error} />
        <PendingList />
        <Tabs.Root value={tab} onValueChange={(v) => setTab(String(v))}>
          <Tabs.List aria-label="設定の種類" className="flex flex-wrap gap-1 border-b border-line">
            {[
              ["projects", "プロジェクト"],
              ["friends", incoming ? `友だち（申し込み ${incoming}）` : "友だち"],
              ["groups", "グループ"],
              ["history", "送った近況"],
            ].map(([value, label]) => (
              <Tabs.Tab
                key={value}
                value={value}
                className="-mb-px min-h-11 cursor-pointer border-b-2 border-transparent px-3 text-[15px] font-semibold text-muted data-[active]:border-accent data-[active]:text-fg"
              >
                {label}
              </Tabs.Tab>
            ))}
          </Tabs.List>
          <Tabs.Panel value="projects" className="pt-6">
            <ProjectsPanel />
          </Tabs.Panel>
          <Tabs.Panel value="friends" className="pt-6">
            <FriendsPanel />
          </Tabs.Panel>
          <Tabs.Panel value="groups" className="pt-6">
            <GroupsPanel />
          </Tabs.Panel>
          <Tabs.Panel value="history" className="pt-6">
            <HistoryPanel />
          </Tabs.Panel>
        </Tabs.Root>
      </div>
    </SettingsContext.Provider>
  );
}

// ---- 確認待ち ----

function PendingList() {
  const { t, snap } = useSettings();
  const { busy, error, run } = useAction();
  if (snap.pending.length === 0) return null;
  return (
    <Card labelledBy="pending-h" className="border-warn/50">
      <h2 id="pending-h" className="m-0 text-lg font-bold">
        確認待ち（{snap.pending.length}）
      </h2>
      <p className="mt-1 mb-3 text-[15px] text-muted">
        共有を広げる変更や友だちの承認です。確定するまで反映されません。
        {t.kind === "mcp-app" && "確定は、ブラウザで Souieba に Passkey でログインして行います。"}
      </p>
      <ErrorNotice error={error} />
      <ul className="m-0 flex list-none flex-col divide-y divide-line p-0">
        {snap.pending.map((p) => (
          <li key={p.pendingId} className="flex flex-wrap items-center justify-between gap-3 py-3">
            <div>
              <p className="m-0 font-semibold">{p.summary}</p>
              <p className="m-0 text-sm text-muted">期限 {formatDate(p.expiresAt)}</p>
            </div>
            <div className="flex gap-2">
              {t.kind === "web" ? (
                <Button disabled={busy} onClick={() => run(() => t.call("souieba_app_decide", { pendingId: p.pendingId, decision: "apply" }))}>
                  確定
                </Button>
              ) : (
                <Button onClick={() => t.openLink(snap.webUrl)}>ブラウザで確定</Button>
              )}
              <Button variant="secondary" disabled={busy} onClick={() => run(() => t.call("souieba_app_decide", { pendingId: p.pendingId, decision: "cancel" }))}>
                取り消す
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}

// ---- プロジェクト ----

function ProjectsPanel() {
  const { t, snap } = useSettings();
  const [name, setName] = useState("");
  const { busy, error, run } = useAction();
  return (
    <div className="flex flex-col gap-6">
      {snap.projects.length === 0 && (
        <Notice>
          <p>
            まだプロジェクトがありません。AI との会話で「この会話を〇〇プロジェクトにして」と頼むか、ここで作ってください。
          </p>
        </Notice>
      )}
      {snap.projects.map((p) => (
        <ProjectCard key={p.projectId} project={p} />
      ))}
      <Card labelledBy="new-project-h">
        <h3 id="new-project-h" className="m-0 mb-3 text-base font-bold">
          プロジェクトを作る
        </h3>
        <Form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void run(() => t.call("souieba_app_project", { action: "create", name: name.trim() })).then((r) => r && setName(""));
          }}
        >
          <TextField label="名前" className="min-w-56 flex-1" maxLength={60} value={name} onChange={(e) => setName(e.currentTarget.value)} />
          <Button type="submit" busy={busy} disabled={!name.trim()}>
            作る
          </Button>
        </Form>
        <div className="mt-3">
          <ErrorNotice error={error} />
        </div>
      </Card>
    </div>
  );
}

function ProjectCard({ project }: { project: Snapshot["projects"][number] }) {
  const { t, snap, refresh } = useSettings();
  const threads = snap.threads.filter((x) => x.projectId === project.projectId);
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(project.name);
  const { busy, error, run } = useAction();
  const headingId = `prj-${project.projectId}`;
  return (
    <Card labelledBy={headingId}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 id={headingId} className="m-0 text-lg font-bold">
          {project.name}
        </h3>
        <StatusBadge view={project.settings} />
      </div>
      <div className="mt-4">
        <ScopeEditor view={project.settings} />
      </div>

      {threads.length > 0 && (
        <section aria-label={`${project.name} の会話`} className="mt-6 border-t border-line pt-4">
          <h4 className="m-0 mb-2 text-base font-bold">このプロジェクトの会話</h4>
          <ul className="m-0 flex list-none flex-col gap-4 p-0">
            {threads.map((th) => (
              <ThreadItem key={th.bindingId} thread={th} />
            ))}
          </ul>
        </section>
      )}

      <div className="mt-6 flex flex-wrap items-end gap-3 border-t border-line pt-4">
        {renaming ? (
          <Form
            className="flex flex-1 flex-wrap items-end gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              void run(() => t.call("souieba_app_project", { action: "rename", projectId: project.projectId, name: name.trim() })).then(
                (r) => r && setRenaming(false),
              );
            }}
          >
            <TextField label="新しい名前" className="min-w-56 flex-1" maxLength={60} value={name} onChange={(e) => setName(e.currentTarget.value)} />
            <Button type="submit" busy={busy} disabled={!name.trim()}>
              変更
            </Button>
            <Button type="button" variant="ghost" onClick={() => setRenaming(false)}>
              やめる
            </Button>
          </Form>
        ) : (
          <>
            <Button variant="secondary" onClick={() => setRenaming(true)}>
              名前を変える
            </Button>
            <ConfirmButton
              label="削除"
              title={`「${project.name}」を削除しますか`}
              description="このプロジェクトの共有設定と会話の紐づけが消え、以後の近況は共有されません。送った近況は期限まで残ります（「送った近況」から撤回できます）。"
              confirmLabel="削除する"
              onConfirm={() => t.call("souieba_app_project", { action: "delete", projectId: project.projectId }).then(refresh)}
            />
          </>
        )}
      </div>
      <div className="mt-3">
        <ErrorNotice error={error} />
      </div>
    </Card>
  );
}

function ThreadItem({ thread }: { thread: Snapshot["threads"][number] }) {
  const { t, snap, refresh } = useSettings();
  const [custom, setCustom] = useState(!thread.settings.inheritedFromProject);
  const [resetPending, setResetPending] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  const project = snap.projects.find((p) => p.projectId === thread.projectId);
  return (
    <li className="rounded-lg border border-line p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="m-0 font-semibold">{thread.label}</p>
        <span className="text-sm text-muted">最後に使用 {formatDate(thread.lastUsedAt)}</span>
      </div>
      {thread.settings.inheritedFromProject && !custom ? (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <p className="m-0 text-[15px] text-muted">プロジェクトの設定を使っています。</p>
          <Button variant="secondary" onClick={() => setCustom(true)}>
            この会話だけ変える
          </Button>
        </div>
      ) : (
        <div className="mt-3 flex flex-col gap-3">
          <ScopeEditor view={thread.settings} initialRules={thread.settings.inheritedFromProject ? project?.settings.rules : undefined} />
          {thread.settings.saved && (
            <div className="flex flex-col gap-2">
              <div>
                <Button
                  variant="ghost"
                  busy={busy}
                  onClick={() =>
                    run(() =>
                      t.call<SaveResult>("souieba_app_save_settings", {
                        scope: { type: "thread", id: thread.bindingId },
                        rules: null,
                        baseRevision: thread.settings.revision,
                      }),
                    ).then((r) => {
                      if (!r) return;
                      // 戻すと共有が広がるときは確認待ちになる（上の「確認待ち」で確定する）
                      if (r.applied) setCustom(false);
                      else setResetPending(r.summary);
                    })
                  }
                >
                  プロジェクトの設定に戻す
                </Button>
              </div>
              {resetPending && (
                <Notice tone="warn" title="共有が広がるので、確認待ちにしました">
                  <p>{resetPending}。画面の上の「確認待ち」で確定してください。</p>
                </Notice>
              )}
            </div>
          )}
        </div>
      )}
      <div className="mt-3 flex flex-wrap gap-3">
        <ConfirmButton
          label="紐づけを外す"
          title={`「${thread.label}」の紐づけを外しますか`}
          description="この会話からは近況を送れなくなります。もう一度使うには、AI に紐づけを頼んでください。"
          confirmLabel="外す"
          onConfirm={() => t.call("souieba_app_project", { action: "unbind", bindingId: thread.bindingId }).then(refresh)}
        />
      </div>
      <ErrorNotice error={error} />
    </li>
  );
}

function StatusBadge({ view }: { view: ScopeView }) {
  if (!view.effective.enabled) return <Badge>共有しない</Badge>;
  return <Badge tone="ok">{view.effective.recipients.length} 人に共有</Badge>;
}

const sameRules = (a: ShareRules, b: ShareRules) => JSON.stringify(normalize(a)) === JSON.stringify(normalize(b));
function normalize(r: ShareRules): ShareRules {
  const u = (xs: string[]) => [...new Set(xs)].sort();
  return {
    enabled: r.enabled,
    targets: { groups: u(r.targets.groups), groupProjects: u(r.targets.groupProjects), persons: u(r.targets.persons) },
    excludes: u(r.excludes),
    classifications: [...r.classifications].sort() as Classification[],
    allowSensitive: r.allowSensitive,
  };
}
const toggle = (xs: string[], x: string, on: boolean) => (on ? [...new Set([...xs, x])] : xs.filter((y) => y !== x));

/** ある範囲（プロジェクト・会話）の共有設定の編集。変更のたびにサーバで差分を計算して見せる */
function ScopeEditor({ view, initialRules }: { view: ScopeView; initialRules?: ShareRules }) {
  const { t, snap } = useSettings();
  const base = initialRules ?? view.rules;
  const [rules, setRules] = useState<ShareRules>(base);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [pending, setPending] = useState<Extract<SaveResult, { applied: false }> | null>(null);
  const [saved, setSaved] = useState(false);
  const { busy, error, run } = useAction();
  const dirty = !sameRules(rules, view.rules) || (initialRules !== undefined && !view.saved);
  const scope: SettingsScope = view.scope;

  // 保存などで設定の revision が変わったら、読み直した設定を反映する。編集中（未保存）の内容は、ほかのカードの操作で消さない
  const seenRevision = useRef(view.revision);
  useEffect(() => {
    if (seenRevision.current === view.revision) return;
    seenRevision.current = view.revision;
    setRules(initialRules ?? view.rules);
  }, [view.revision]);

  useEffect(() => {
    if (!dirty) {
      setPreview(null);
      return;
    }
    let live = true;
    const timer = setTimeout(() => {
      t.call<Preview>("souieba_app_preview", { scope, rules }).then(
        (p) => live && setPreview(p),
        () => live && setPreview(null),
      );
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [dirty, rules, scope, t]);

  const friends = snap.connections.filter((c) => c.status === "accepted");
  const groupProjects = snap.groups.flatMap((g) => g.projects.filter((p) => p.joined).map((p) => ({ ...p, groupName: g.name })));
  const everyone = useMemo(() => {
    const m = new Map<string, string>();
    for (const c of friends) m.set(c.personId, c.displayName);
    for (const g of snap.groups) for (const p of g.members) m.set(p.personId, p.displayName);
    for (const r of view.effective.recipients) m.set(r.personId, r.displayName);
    return [...m];
  }, [friends, snap.groups, view.effective.recipients]);
  const set = (patch: Partial<ShareRules>) => {
    setSaved(false);
    setPending(null);
    setRules((r) => ({ ...r, ...patch }));
  };
  const setTargets = (patch: Partial<ShareRules["targets"]>) => set({ targets: { ...rules.targets, ...patch } });
  const id = (s: string) => `${scope.id}-${s}`;

  const shown = preview ?? {
    expands: false,
    recipients: view.effective.enabled ? view.effective.recipients : [],
    excluded: view.effective.excluded,
    unreachable: view.effective.unreachable,
    contents: view.effective.contents.map((c) => c.label),
    addedRecipients: [],
    removedRecipients: [],
  };

  return (
    <Form
      className="flex flex-col gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        void run(() => t.call<SaveResult>("souieba_app_save_settings", { scope, rules, baseRevision: view.revision })).then((r) => {
          if (!r) return;
          if (r.applied) setSaved(true);
          else setPending(r);
        });
      }}
    >
      <SwitchField
        checked={rules.enabled}
        onChange={(v) => set({ enabled: v })}
        label="近況を自動で共有する"
        description="オンにすると、AI が送った近況のうち、下で選んだ内容だけが選んだ相手に届きます。"
      />

      {rules.enabled && (
        <>
          <Fieldset.Root className="m-0 flex flex-col gap-1 border-0 p-0">
            <Fieldset.Legend className="mb-1 text-[15px] font-bold">届ける相手</Fieldset.Legend>
            {friends.length === 0 && groupProjects.length === 0 && snap.groups.length === 0 && (
              <p className="m-0 text-[15px] text-muted">まだ友だちもグループもいません。「友だち」から招待リンクを作れます。</p>
            )}
            {snap.groups.map((g) => (
              <CheckboxField
                key={g.groupId}
                checked={rules.targets.groups.includes(g.groupId)}
                onChange={(v) => setTargets({ groups: toggle(rules.targets.groups, g.groupId, v) })}
                label={`グループ「${g.name}」の全員`}
                description={`${g.members.length} 人`}
              />
            ))}
            {groupProjects.map((p) => (
              <CheckboxField
                key={p.groupProjectId}
                checked={rules.targets.groupProjects.includes(p.groupProjectId)}
                onChange={(v) => setTargets({ groupProjects: toggle(rules.targets.groupProjects, p.groupProjectId, v) })}
                label={`「${p.groupName}」のプロジェクト「${p.name}」の参加者`}
                description={`${p.participantCount} 人`}
              />
            ))}
            {friends.map((f) => (
              <CheckboxField
                key={f.personId}
                checked={rules.targets.persons.includes(f.personId)}
                onChange={(v) => setTargets({ persons: toggle(rules.targets.persons, f.personId, v) })}
                label={f.displayName}
              />
            ))}
          </Fieldset.Root>

          <Fieldset.Root className="m-0 flex flex-col gap-1 border-0 p-0">
            <Fieldset.Legend className="mb-1 text-[15px] font-bold">共有する内容</Fieldset.Legend>
            {snap.classifications.map((c) => (
              <CheckboxField
                key={c.classification}
                checked={rules.classifications.includes(c.classification)}
                onChange={(v) => set({ classifications: toggle(rules.classifications, c.classification, v) as Classification[] })}
                label={c.label}
              />
            ))}
            <CheckboxField
              checked={rules.allowSensitive}
              onChange={(v) => set({ allowSensitive: v })}
              label="「機微」とした近況も共有する"
              description="ふだんはオフのままにしてください。"
            />
          </Fieldset.Root>

          {everyone.length > 0 && (
            <details className="rounded-lg border border-line px-4 py-2">
              <summary className="min-h-11 cursor-pointer py-2 text-[15px] font-semibold" id={id("excl")}>
                除く人（{rules.excludes.length}）
              </summary>
              <Fieldset.Root className="m-0 flex flex-col gap-1 border-0 p-0 pb-2">
                <Fieldset.Legend className="sr-only">どの経路でも届けない人</Fieldset.Legend>
                {everyone.map(([pid, nm]) => (
                  <CheckboxField key={pid} checked={rules.excludes.includes(pid)} onChange={(v) => set({ excludes: toggle(rules.excludes, pid, v) })} label={nm} />
                ))}
              </Fieldset.Root>
            </details>
          )}
        </>
      )}

      <Outcome preview={shown} changed={dirty} />

      <ErrorNotice error={error} />
      {saved && !dirty && <Notice tone="ok">保存しました。</Notice>}
      {pending && (
        <Notice tone="warn" title="共有を広げる変更です。内容を確かめて確定してください">
          <p>{pending.summary}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            {t.kind === "web" ? (
              <Button
                busy={busy}
                onClick={() =>
                  run(() => t.call("souieba_app_decide", { pendingId: pending.pendingId, decision: "apply" })).then((r) => {
                    if (r) {
                      setPending(null);
                      setSaved(true);
                    }
                  })
                }
              >
                確定する
              </Button>
            ) : (
              <Button onClick={() => t.openLink(snap.webUrl)}>ブラウザで確定する</Button>
            )}
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => run(() => t.call("souieba_app_decide", { pendingId: pending.pendingId, decision: "cancel" })).then(() => setPending(null))}
            >
              やめる
            </Button>
          </div>
        </Notice>
      )}
      {!pending && (
        <div className="flex flex-wrap gap-3">
          <Button type="submit" busy={busy} busyLabel="保存しています…" disabled={!dirty}>
            {preview?.expands ? "確認へ進む" : "保存"}
          </Button>
          {dirty && (
            <Button type="button" variant="ghost" onClick={() => setRules(base)}>
              元に戻す
            </Button>
          )}
        </div>
      )}
    </Form>
  );
}

/** 実際に届く人・除外した人・共有できる内容と、変更前との差分 */
function Outcome({ preview, changed }: { preview: Preview; changed: boolean }) {
  const names = (xs: { displayName: string }[]) => (xs.length ? xs.map((x) => x.displayName).join("、") : "なし");
  return (
    <section aria-live="polite" className="rounded-lg bg-subtle px-4 py-3 text-[15px]">
      <h4 className="m-0 mb-1 text-[15px] font-bold">{changed ? "保存すると" : "いまの設定では"}</h4>
      <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        <dt className="text-muted">届く人</dt>
        <dd className="m-0">{names(preview.recipients)}</dd>
        <dt className="text-muted">内容</dt>
        <dd className="m-0">{preview.recipients.length ? preview.contents.join("、") || "なし" : "—"}</dd>
        {preview.excluded.length > 0 && (
          <>
            <dt className="text-muted">除いた人</dt>
            <dd className="m-0">{names(preview.excluded)}</dd>
          </>
        )}
        {changed && preview.addedRecipients.length > 0 && (
          <>
            <dt className="font-semibold text-warn">新しく届く人</dt>
            <dd className="m-0 font-semibold">{names(preview.addedRecipients)}</dd>
          </>
        )}
        {changed && preview.removedRecipients.length > 0 && (
          <>
            <dt className="text-muted">届かなくなる人</dt>
            <dd className="m-0">{names(preview.removedRecipients)}</dd>
          </>
        )}
      </dl>
      {preview.unreachable.length > 0 && (
        <p className="m-0 mt-2 text-sm text-muted">選んだ相手のうち {preview.unreachable.length} 件は、いまはつながっていないため届きません。</p>
      )}
      {changed && preview.expands && <p className="m-0 mt-2 text-sm font-semibold text-warn">共有を広げる変更なので、保存のあとで確定が必要です。</p>}
    </section>
  );
}

// ---- 友だち ----

function FriendsPanel() {
  const { t, snap, refresh } = useSettings();
  const { busy, error, run } = useAction();
  const respond = (personId: string, response: string) => run(() => t.call("souieba_app_connection", { personId, response }));
  const groups: [string, Snapshot["connections"]][] = [
    ["届いた申し込み", snap.connections.filter((c) => c.status === "pending" && c.direction === "incoming")],
    ["友だち", snap.connections.filter((c) => c.status === "accepted")],
    ["送った申し込み", snap.connections.filter((c) => c.status === "pending" && c.direction === "outgoing")],
    ["ブロック中", snap.connections.filter((c) => c.status === "blocked")],
  ];
  return (
    <div className="flex flex-col gap-6">
      <InviteCard kind="connection" />
      <ErrorNotice error={error} />
      {groups.map(([title, list]) =>
        list.length === 0 && title !== "友だち" ? null : (
          <Card key={title}>
            <h3 className="m-0 mb-2 text-base font-bold">
              {title}（{list.length}）
            </h3>
            {list.length === 0 ? (
              <p className="m-0 text-[15px] text-muted">まだいません。招待リンクを作って送ってください。</p>
            ) : (
              <ul className="m-0 flex list-none flex-col divide-y divide-line p-0">
                {list.map((c) => (
                  <li key={c.personId} className="flex flex-wrap items-center justify-between gap-3 py-3">
                    <span className="font-semibold">{c.displayName}</span>
                    <div className="flex flex-wrap gap-2">
                      {c.status === "pending" && c.direction === "incoming" && (
                        <>
                          <Button disabled={busy} onClick={() => respond(c.personId, "accept")}>
                            承認
                          </Button>
                          <Button variant="secondary" disabled={busy} onClick={() => respond(c.personId, "reject")}>
                            断る
                          </Button>
                        </>
                      )}
                      {c.status === "pending" && c.direction === "outgoing" && (
                        <Button variant="secondary" disabled={busy} onClick={() => respond(c.personId, "remove")}>
                          取り下げる
                        </Button>
                      )}
                      {c.status === "accepted" && (
                        <ConfirmButton
                          label="解除"
                          title={`${c.displayName} さんとのつながりを解除しますか`}
                          description="お互いに近況が届かなくなります。もう一度つながるには、招待か申し込みが必要です。"
                          confirmLabel="解除する"
                          onConfirm={() => t.call("souieba_app_connection", { personId: c.personId, response: "remove" }).then(refresh)}
                        />
                      )}
                      {c.status === "blocked" ? (
                        <Button variant="secondary" disabled={busy} onClick={() => respond(c.personId, "unblock")}>
                          ブロックを解除
                        </Button>
                      ) : (
                        <ConfirmButton
                          label="ブロック"
                          title={`${c.displayName} さんをブロックしますか`}
                          description="相手からの申し込みと近況が届かなくなり、あなたの近況も届きません。相手には知らされません。"
                          confirmLabel="ブロックする"
                          triggerVariant="ghost"
                          onConfirm={() => t.call("souieba_app_connection", { personId: c.personId, response: "block" }).then(refresh)}
                        />
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        ),
      )}
    </div>
  );
}

/** 招待リンクの作成。リンクは一度だけ表示する（サーバにはハッシュしか残らない） */
function InviteCard({ kind, groupId, groupProjectIds }: { kind: "connection" | "group"; groupId?: string; groupProjectIds?: string[] }) {
  const { t, snap } = useSettings();
  const [link, setLink] = useState<{ url: string; expiresAt: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const { busy, error, run } = useAction();
  const open = snap.invites.filter((i) => i.kind === kind && (kind === "connection" || i.groupId === groupId));
  const body: ReactNode = (
    <>
      <p className="m-0 mb-3 text-[15px] text-muted">
        {kind === "connection" ? "リンクを開いて受け入れた人と友だちになります。" : "リンクを開いて受け入れた人が、このグループに参加します。"}
        リンクは7日間有効です。知らない人に渡さないでください。
      </p>
      {link ? (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <code className="flex-1 rounded-lg border border-line bg-subtle px-3 py-2.5 font-mono text-sm break-all">{link.url}</code>
            <Button
              variant="secondary"
              onClick={async () => {
                await navigator.clipboard?.writeText(link.url).catch(() => undefined);
                setCopied(true);
              }}
            >
              {copied ? "コピーしました" : "コピー"}
            </Button>
          </div>
          <p className="m-0 text-sm text-muted" role="status">
            このリンクは今だけ表示されます。期限 {formatDate(link.expiresAt)}
          </p>
        </div>
      ) : (
        <Button
          variant="secondary"
          busy={busy}
          busyLabel="作っています…"
          onClick={() =>
            run(() => t.call<{ url: string; expiresAt: string }>("souieba_app_invite", { action: "create", kind, groupId, groupProjectIds })).then(
              (r) => r && setLink(r),
            )
          }
        >
          招待リンクを作る
        </Button>
      )}
      <ErrorNotice error={error} />
      {open.length > 0 && (
        <ul className="m-0 mt-3 flex list-none flex-col gap-2 p-0 text-sm">
          {open.map((i) => (
            <li key={i.inviteId} className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-muted">
                有効な招待 {i.uses}/{i.maxUses} 回使用・期限 {formatDate(i.expiresAt)}
              </span>
              <Button variant="ghost" disabled={busy} onClick={() => run(() => t.call("souieba_app_invite", { action: "revoke", inviteId: i.inviteId }))}>
                無効にする
              </Button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
  if (kind === "group") return <div className="flex flex-col gap-2">{body}</div>;
  return (
    <Card labelledBy="invite-h">
      <h3 id="invite-h" className="m-0 mb-2 text-base font-bold">
        友だちを招待
      </h3>
      {body}
    </Card>
  );
}

// ---- グループ ----

function GroupsPanel() {
  const { t, snap } = useSettings();
  const [name, setName] = useState("");
  const { busy, error, run } = useAction();
  return (
    <div className="flex flex-col gap-6">
      {snap.groups.map((g) => (
        <GroupCard key={g.groupId} group={g} />
      ))}
      <Card labelledBy="new-group-h">
        <h3 id="new-group-h" className="m-0 mb-3 text-base font-bold">
          グループを作る
        </h3>
        <Form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void run(() => t.call("souieba_app_group", { action: "create", name: name.trim() })).then((r) => r && setName(""));
          }}
        >
          <TextField label="名前" className="min-w-56 flex-1" maxLength={60} value={name} onChange={(e) => setName(e.currentTarget.value)} />
          <Button type="submit" busy={busy} disabled={!name.trim()}>
            作る
          </Button>
        </Form>
        <div className="mt-3">
          <ErrorNotice error={error} />
        </div>
      </Card>
    </div>
  );
}

function GroupCard({ group }: { group: Snapshot["groups"][number] }) {
  const { t, snap, refresh } = useSettings();
  const owner = group.role === "owner";
  const [projectName, setProjectName] = useState("");
  const [denied, setDenied] = useState<Classification[]>(group.deniedClassifications);
  const { busy, error, run } = useAction();
  const headingId = `grp-${group.groupId}`;
  const call = (args: Record<string, unknown>) => run(() => t.call("souieba_app_group", { groupId: group.groupId, ...args }));
  return (
    <Card labelledBy={headingId}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 id={headingId} className="m-0 text-lg font-bold">
          {group.name}
        </h3>
        <Badge>{owner ? "管理者" : "メンバー"}</Badge>
      </div>
      <ErrorNotice error={error} />

      <h4 className="mt-4 mb-1 text-[15px] font-bold">メンバー（{group.members.length}）</h4>
      <ul className="m-0 flex list-none flex-col divide-y divide-line p-0">
        {group.members.map((m) => (
          <li key={m.personId} className="flex min-h-11 flex-wrap items-center justify-between gap-2">
            <span>{m.displayName}</span>
            {owner && m.personId !== snap.me.personId && (
              <ConfirmButton
                label="外す"
                title={`${m.displayName} さんをグループから外しますか`}
                description="このグループ経由の近況が届かなくなります。"
                confirmLabel="外す"
                triggerVariant="ghost"
                onConfirm={() => t.call("souieba_app_group", { action: "remove_member", groupId: group.groupId, personId: m.personId }).then(refresh)}
              />
            )}
          </li>
        ))}
      </ul>

      <h4 className="mt-5 mb-1 text-[15px] font-bold">グループのプロジェクト</h4>
      {group.projects.length === 0 && <p className="m-0 text-[15px] text-muted">まだありません。</p>}
      <ul className="m-0 flex list-none flex-col divide-y divide-line p-0">
        {group.projects.map((p) => (
          <li key={p.groupProjectId} className="flex min-h-11 flex-wrap items-center justify-between gap-2">
            <span>
              {p.name} <span className="text-sm text-muted">参加 {p.participantCount} 人</span>
            </span>
            <Button variant="secondary" disabled={busy} onClick={() => call({ action: p.joined ? "leave_project" : "join_project", groupProjectId: p.groupProjectId })}>
              {p.joined ? "抜ける" : "参加する"}
            </Button>
          </li>
        ))}
      </ul>
      {owner && (
        <Form
          className="mt-3 flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void call({ action: "create_project", name: projectName.trim() }).then((r) => r && setProjectName(""));
          }}
        >
          <TextField label="プロジェクトを追加" className="min-w-56 flex-1" maxLength={60} value={projectName} onChange={(e) => setProjectName(e.currentTarget.value)} />
          <Button type="submit" variant="secondary" busy={busy} disabled={!projectName.trim()}>
            追加
          </Button>
        </Form>
      )}

      {owner && (
        <Fieldset.Root className="m-0 mt-5 flex flex-col gap-1 border-0 p-0">
          <Fieldset.Legend className="mb-1 text-[15px] font-bold">グループの方針: このグループには届けない内容</Fieldset.Legend>
          {snap.classifications.map((c) => (
            <CheckboxField
              key={c.classification}
              checked={denied.includes(c.classification)}
              onChange={(v) => setDenied((d) => toggle(d, c.classification, v) as Classification[])}
              label={c.label}
            />
          ))}
          <div className="mt-2">
            <Button
              variant="secondary"
              busy={busy}
              disabled={JSON.stringify([...denied].sort()) === JSON.stringify([...group.deniedClassifications].sort())}
              onClick={() => call({ action: "set_policy", deniedClassifications: denied })}
            >
              方針を保存
            </Button>
          </div>
        </Fieldset.Root>
      )}

      {owner && (
        <details className="mt-5 rounded-lg border border-line px-4 py-2">
          <summary className="min-h-11 cursor-pointer py-2 text-[15px] font-semibold">メンバーを招待</summary>
          <InviteCard kind="group" groupId={group.groupId} groupProjectIds={group.projects.filter((p) => p.joined).map((p) => p.groupProjectId)} />
        </details>
      )}

      <div className="mt-5 border-t border-line pt-4">
        <ConfirmButton
          label="グループを抜ける"
          title={`「${group.name}」を抜けますか`}
          description="このグループ経由の近況が届かなくなり、あなたの近況もこのグループには届きません。"
          confirmLabel="抜ける"
          onConfirm={() => t.call("souieba_app_group", { action: "leave", groupId: group.groupId }).then(refresh)}
        />
      </div>
    </Card>
  );
}

// ---- 送った近況 ----

function HistoryPanel() {
  const { t } = useSettings();
  const [history, setHistory] = useState<History | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    t.call<History>("souieba_app_history").then(setHistory, setError);
  }, [t]);
  if (error) return <ErrorNotice error={error} />;
  if (!history) return <Loading />;
  return (
    <div className="flex flex-col gap-6">
      <Card>
        <h3 className="m-0 mb-2 text-base font-bold">送った近況（新しい順）</h3>
        {history.contexts.length === 0 ? (
          <p className="m-0 text-[15px] text-muted">まだありません。</p>
        ) : (
          <ul className="m-0 flex list-none flex-col divide-y divide-line p-0">
            {history.contexts.map((c) => (
              <li key={c.contextId} className="flex flex-col gap-1 py-3">
                <p className={`m-0 break-words whitespace-pre-wrap ${c.text === null ? "text-muted" : ""}`}>{c.text ?? "（本文は削除しました）"}</p>
                <p className="m-0 flex flex-wrap items-center gap-2 text-sm text-muted">
                  {formatDate(c.createdAt)}
                  {c.status === "revoked" && <Badge tone="danger">撤回済み</Badge>}
                  {c.status === "held" && <Badge tone="warn">保留</Badge>}
                  {c.sensitivity === "sensitive" && <Badge>機微</Badge>}
                </p>
              </li>
            ))}
          </ul>
        )}
        <p className="m-0 mt-3 text-sm text-muted">撤回は AI に「さっきの近況を取り消して」と頼むと行えます。</p>
      </Card>
    </div>
  );
}
