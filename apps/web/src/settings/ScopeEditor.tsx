import { Fieldset } from "@base-ui/react/fieldset";
import { Form } from "@base-ui/react/form";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button, CheckboxField, ErrorNotice, Notice, SwitchField, TextField } from "../ui/kit.tsx";
import { useAction, useSettings } from "./context.tsx";
import { toggle } from "./shared.tsx";
import type { Preview, SaveResult, ScopeView, SettingsScope, ShareRules } from "./types.ts";

const exclusionLines = (text: string) => text.split("\n").map((x) => x.replace(/\s+/g, " ").trim()).filter(Boolean);

/** サーバと同じ形にそろえる。除外の3つは、省くと「今の値を残す」になるので必ず入れる */
function normalize(r: ShareRules): ShareRules {
  const u = <T extends string>(xs: T[]) => [...new Set(xs)].sort();
  return {
    enabled: r.enabled,
    targets: { groups: u(r.targets.groups), persons: u(r.targets.persons) },
    excludes: u(r.excludes),
    classifications: u(r.classifications),
    allowSensitive: r.allowSensitive,
    deniedDomains: u(r.deniedDomains ?? []),
    customExclusions: exclusionLines(r.customExclusions?.join("\n") ?? ""),
    publicResultsOnly: r.publicResultsOnly ?? false,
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
  const [saved, setSaved] = useState<string | null>(null);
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
      t.call<Preview>("souieba_app_preview", { scope, rules: normalize(rules) }).then(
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
  const everyone = useMemo(() => {
    const m = new Map<string, string>();
    for (const c of snap.connections) if (c.status === "accepted") m.set(c.personId, c.displayName);
    for (const g of snap.groups) for (const p of g.members) m.set(p.personId, p.displayName);
    for (const r of view.effective.recipients) m.set(r.personId, r.displayName);
    m.delete(snap.me.personId);
    return [...m];
  }, [snap.connections, snap.groups, snap.me.personId, view.effective.recipients]);
  const set = (patch: Partial<ShareRules>) => {
    setSaved(null);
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

  return (
    <Form
      className="flex flex-col gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        void run(() => t.call<SaveResult>("souieba_policy_set", { scope, rules: normalize(rules), baseRevision: view.revision })).then((r) => {
          if (r) setSaved(r.summary);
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
            {friends.length === 0 && snap.groups.length === 0 && (
              <p className="m-0 text-[15px] text-muted">まだフレンドもグループもいません。「フレンド」からユーザー名で追加できます。</p>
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
            {friends.map((f) => (
              <CheckboxField
                key={f.personId}
                checked={rules.targets.persons.includes(f.personId)}
                onChange={(v) => setTargets({ persons: toggle(rules.targets.persons, f.personId, v) })}
                label={f.displayName}
                description={f.handle ? `@${f.handle}` : undefined}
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
            <CheckboxField
              checked={rules.publicResultsOnly ?? false}
              onChange={(v) => set({ publicResultsOnly: v })}
              label="公開済みの成果だけを共有する"
              description="オンにすると、途中経過や日常の話は届きません。"
            />
          </Fieldset.Root>

          <Fieldset.Root className="m-0 flex flex-col gap-1 border-0 p-0">
            <Fieldset.Legend className="mb-1 text-[15px] font-bold">共有しない話</Fieldset.Legend>
            {snap.domains.map((d) => (
              <CheckboxField
                key={d.domain}
                checked={rules.deniedDomains?.includes(d.domain) ?? false}
                onChange={(v) => set({ deniedDomains: toggle(rules.deniedDomains ?? [], d.domain, v) })}
                label={d.label}
              />
            ))}
            {!!rules.deniedDomains?.length && <p className="m-0 text-sm text-muted">選んだ話が混ざる近況と、どの話か分からない近況も止めます。</p>}
            <TextField
              className="mt-2"
              label="ほかに共有しないこと"
              description="1行に1つ、種類で書いてください（例: 未公開の研究の内容）。AI が送る前に照らし合わせます。"
              value={rules.customExclusions?.join("\n") ?? ""}
              onChange={(e) => set({ customExclusions: e.currentTarget.value ? e.currentTarget.value.split("\n") : [] })}
              render={<textarea rows={2} className="resize-y py-2" />}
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
      {saved !== null && !dirty && (
        <Notice tone="ok" title="保存しました。">
          <p>{saved}</p>
        </Notice>
      )}
      <div className="flex flex-wrap gap-3">
        <Button type="submit" busy={busy} busyLabel="保存しています…" disabled={!dirty}>
          保存
        </Button>
        {dirty && (
          <Button type="button" variant="ghost" onClick={() => setRules(base)}>
            元に戻す
          </Button>
        )}
      </div>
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
    ? `保存すると ${preview.recipients.length} 人に届きます${preview.addedRecipients.length ? `（新しく ${preview.addedRecipients.length} 人）` : ""}`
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
      {changed && preview.expands && <p className="m-0 mt-2 text-sm text-muted">共有が広がる変更です。保存するとすぐ届くようになるので、届く人を確かめてください。</p>}
    </div>
  );
}
