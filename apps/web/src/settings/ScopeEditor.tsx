import { Fieldset } from "@base-ui/react/fieldset";
import { Form } from "@base-ui/react/form";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button, CheckboxField, ErrorNotice, Notice, SwitchField } from "../ui/kit.tsx";
import { useAction, useSettings } from "./context.tsx";
import { toggle } from "./shared.tsx";
import type { Preview, SaveResult, ScopeView, SettingsScope, ShareRules } from "./types.ts";

function normalize(r: ShareRules): ShareRules {
  const u = <T extends string>(xs: T[]) => [...new Set(xs)].sort();
  return {
    enabled: r.enabled,
    targets: { groups: u(r.targets.groups), groupProjects: u(r.targets.groupProjects), persons: u(r.targets.persons) },
    excludes: u(r.excludes),
    classifications: u(r.classifications),
    allowSensitive: r.allowSensitive,
  };
}
const sameRules = (a: ShareRules, b: ShareRules) => JSON.stringify(normalize(a)) === JSON.stringify(normalize(b));

/**
 * ある範囲（プロジェクト・会話）の共有設定の編集。変更のたびにサーバで差分を計算して見せる。
 * initialRules: 会話の設定をまだ持たないとき、編集の出発点にする Project の設定
 */
export function ScopeEditor({ view, initialRules }: { view: ScopeView; initialRules?: ShareRules }) {
  const { t, snap } = useSettings();
  const base = initialRules ?? view.rules;
  const [rules, setRules] = useState<ShareRules>(base);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [pendingResult, setPendingResult] = useState<Extract<SaveResult, { applied: false }> | null>(null);
  const [saved, setSaved] = useState(false);
  const { busy, error, run } = useAction();
  const dirty = !sameRules(rules, view.rules) || (initialRules !== undefined && !view.saved);
  const scope: SettingsScope = view.scope;
  // 確認待ちは、ほかの場所（上の「確認待ち」・ブラウザ）で確定・取り消しされたら消す
  const pending = pendingResult && snap.pending.some((p) => p.pendingId === pendingResult.pendingId) ? pendingResult : null;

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
    for (const c of snap.connections) if (c.status === "accepted") m.set(c.personId, c.displayName);
    for (const g of snap.groups) for (const p of g.members) m.set(p.personId, p.displayName);
    for (const r of view.effective.recipients) m.set(r.personId, r.displayName);
    m.delete(snap.me.personId);
    return [...m];
  }, [snap.connections, snap.groups, snap.me.personId, view.effective.recipients]);
  const set = (patch: Partial<ShareRules>) => {
    setSaved(false);
    setPendingResult(null);
    setRules((r) => ({ ...r, ...patch }));
  };
  const setTargets = (patch: Partial<ShareRules["targets"]>) => set({ targets: { ...rules.targets, ...patch } });

  const shown = preview ?? {
    expands: false,
    recipients: view.effective.enabled ? view.effective.recipients : [],
    excluded: view.effective.excluded,
    unreachable: view.effective.unreachable,
    contents: view.effective.contents.map((c) => c.label),
    addedRecipients: [],
    removedRecipients: [],
  };
  const decide = (decision: "apply" | "cancel") =>
    run(() => t.call("souieba_app_decide", { pendingId: pending!.pendingId, decision })).then((r) => {
      if (r === undefined) return;
      setPendingResult(null);
      if (decision === "apply") setSaved(true);
    });

  return (
    <Form
      className="flex flex-col gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        void run(() => t.call<SaveResult>("souieba_app_save_settings", { scope, rules, baseRevision: view.revision })).then((r) => {
          if (!r) return;
          if (r.applied) setSaved(true);
          else setPendingResult(r);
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
                onChange={(v) => set({ classifications: toggle(rules.classifications, c.classification, v) })}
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
              <summary className="min-h-11 cursor-pointer py-2 text-[15px] font-semibold">除く人（{rules.excludes.length}）</summary>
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
            <Button busy={busy} onClick={() => void decide("apply")}>
              確定する
            </Button>
            <Button variant="secondary" disabled={busy} onClick={() => void decide("cancel")}>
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

/**
 * 実際に届く人・除外した人・共有できる内容と、変更前との差分。
 * 編集のたびに全体を読み上げないよう、ライブリージョンは短い要約の1行だけにする
 */
function Outcome({ preview, changed }: { preview: Preview; changed: boolean }) {
  const names = (xs: { displayName: string }[]) => (xs.length ? xs.map((x) => x.displayName).join("、") : "なし");
  const summary = changed
    ? `保存すると ${preview.recipients.length} 人に届きます${preview.addedRecipients.length ? `（新しく ${preview.addedRecipients.length} 人）` : ""}${preview.expands ? "。共有を広げる変更です" : ""}`
    : "";
  return (
    <div className="rounded-lg bg-subtle px-4 py-3 text-[15px]">
      <p className="sr-only" aria-live="polite">
        {summary}
      </p>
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
    </div>
  );
}
