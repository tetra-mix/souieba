import { Fieldset } from "@base-ui/react/fieldset";
import { useEffect, useState } from "react";
import { Badge, Button, Card, CheckboxField, ConfirmButton, ErrorNotice } from "../ui/kit.tsx";
import { useAction, useSettings } from "./context.tsx";
import { InviteCard } from "./InviteCard.tsx";
import { NameForm, WebOnlyButton, toggle } from "./shared.tsx";
import type { Classification, Snapshot } from "./types.ts";

export function GroupsPanel() {
  const { t, snap } = useSettings();
  return (
    <div className="flex flex-col gap-6">
      {snap.groups.map((g) => (
        <GroupCard key={g.groupId} group={g} />
      ))}
      <Card labelledBy="new-group-h">
        <h3 id="new-group-h" className="m-0 mb-3 text-base font-bold">
          グループを作る
        </h3>
        <NameForm label="名前" submitLabel="作る" onSubmit={(name) => t.call("souieba_app_group", { action: "create", name })} />
      </Card>
    </div>
  );
}

const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));

function GroupCard({ group }: { group: Snapshot["groups"][number] }) {
  const { t, snap, refresh } = useSettings();
  const owner = group.role === "owner";
  const [denied, setDenied] = useState<Classification[]>(group.deniedClassifications);
  const { busy, error, run } = useAction();
  const headingId = `grp-${group.groupId}`;
  const call = (args: Record<string, unknown>) => run(() => t.call("souieba_app_group", { groupId: group.groupId, ...args }));
  // 保存した方針を読み直したら、選択もそれに合わせる
  const savedDenied = group.deniedClassifications.join(",");
  useEffect(() => setDenied(group.deniedClassifications), [savedDenied]);
  const policyChanged = !sameSet(denied, group.deniedClassifications);
  // 届けない内容を減らすと、メンバー全員の共有が広がる（Web だけで保存できる）
  const relaxing = group.deniedClassifications.some((c) => !denied.includes(c));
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
            {p.joined ? (
              <Button variant="secondary" disabled={busy} onClick={() => call({ action: "leave_project", groupProjectId: p.groupProjectId })}>
                抜ける
              </Button>
            ) : (
              // 参加すると、このプロジェクト宛ての近況が自分にも届き、自分の設定の宛先にもなる
              <WebOnlyButton variant="secondary" label="参加する" busy={busy} onWeb={() => void call({ action: "join_project", groupProjectId: p.groupProjectId })} />
            )}
          </li>
        ))}
      </ul>
      {owner && (
        <div className="mt-3 flex">
          <NameForm
            label="プロジェクトを追加"
            submitLabel="追加"
            secondary
            onSubmit={(name) => t.call("souieba_app_group", { action: "create_project", groupId: group.groupId, name })}
          />
        </div>
      )}

      {owner && (
        <Fieldset.Root className="m-0 mt-5 flex flex-col gap-1 border-0 p-0">
          <Fieldset.Legend className="mb-1 text-[15px] font-bold">グループの方針: このグループには届けない内容</Fieldset.Legend>
          {snap.classifications.map((c) => (
            <CheckboxField
              key={c.classification}
              checked={denied.includes(c.classification)}
              onChange={(v) => setDenied((d) => toggle(d, c.classification, v))}
              label={c.label}
            />
          ))}
          <div className="mt-2">
            {relaxing ? (
              <WebOnlyButton variant="secondary" label="方針を保存" busy={busy} onWeb={() => void call({ action: "set_policy", deniedClassifications: denied })} />
            ) : (
              <Button variant="secondary" busy={busy} disabled={!policyChanged} onClick={() => call({ action: "set_policy", deniedClassifications: denied })}>
                方針を保存
              </Button>
            )}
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
          description="このグループ経由の近況が届かなくなり、あなたの近況もこのグループには届きません。グループのプロジェクトからも抜けます。"
          confirmLabel="抜ける"
          onConfirm={() => t.call("souieba_app_group", { action: "leave", groupId: group.groupId }).then(refresh)}
        />
      </div>
    </Card>
  );
}
