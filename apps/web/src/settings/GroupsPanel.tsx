import { Fieldset } from "@base-ui/react/fieldset";
import { useEffect, useState } from "react";
import { Badge, Button, Card, CheckboxField, ConfirmButton, ErrorNotice, SwitchField, formatDate } from "../ui/kit.tsx";
import { useAction, useSettings } from "./context.tsx";
import { InviteCard } from "./InviteCard.tsx";
import { NameForm, PersonName, ROLE_LABEL, isAdmin, toggle } from "./shared.tsx";
import type { Classification, Snapshot } from "./types.ts";

type Group = Snapshot["groups"][number];

export function GroupsPanel() {
  const { t, snap } = useSettings();
  return (
    <div className="flex flex-col gap-6">
      <GroupInvites />
      {snap.groups.map((g) => (
        <GroupCard key={g.groupId} group={g} />
      ))}
      <Card labelledBy="new-group-h">
        <h3 id="new-group-h" className="m-0 mb-1 text-base font-bold">
          グループを作る
        </h3>
        <p className="m-0 mb-3 text-[15px] text-muted">作ったあとで、フレンドを招待できます。</p>
        <NameForm label="名前" submitLabel="作る" onSubmit={(name) => t.call("souieba_app_group", { action: "create", name })} />
      </Card>
    </div>
  );
}

/** 自分に届いたグループへの招待 */
function GroupInvites() {
  const { t, snap } = useSettings();
  const { busy, error, run } = useAction();
  if (snap.groupInvites.length === 0) return null;
  const answer = (inviteId: string, acceptInvite: boolean) => run(() => t.call("souieba_app_connection", { inviteId, acceptInvite }));
  return (
    <Card labelledBy="group-invites-h">
      <h3 id="group-invites-h" className="m-0 mb-1 text-base font-bold">
        届いた招待（{snap.groupInvites.length}）
      </h3>
      <p className="m-0 mb-2 text-[15px] text-muted">参加すると、グループのメンバーになります。近況は自動では共有されません。</p>
      <ErrorNotice error={error} />
      <ul className="m-0 flex list-none flex-col divide-y divide-line p-0">
        {snap.groupInvites.map((i) => (
          <li key={i.inviteId} className="flex flex-wrap items-center justify-between gap-3 py-3">
            <div>
              <p className="m-0 font-semibold">
                {i.inviter.displayName} さんから「{i.group.name}」への招待
              </p>
              <p className="m-0 text-sm text-muted">期限 {formatDate(i.expiresAt)}</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button disabled={busy} onClick={() => answer(i.inviteId, true)}>
                参加する
              </Button>
              <Button variant="secondary" disabled={busy} onClick={() => answer(i.inviteId, false)}>
                断る
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}

const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));

function GroupCard({ group }: { group: Group }) {
  const { t, snap, refresh } = useSettings();
  const owner = group.role === "owner";
  const admin = isAdmin(group.role);
  const [renaming, setRenaming] = useState(false);
  const [denied, setDenied] = useState<Classification[]>(group.deniedClassifications);
  const { busy, error, run } = useAction();
  const headingId = `grp-${group.groupId}`;
  const call = (args: Record<string, unknown>) => run(() => t.call("souieba_app_group", { groupId: group.groupId, ...args }));
  // 保存した方針を読み直したら、選択もそれに合わせる
  const savedDenied = group.deniedClassifications.join(",");
  useEffect(() => setDenied(group.deniedClassifications), [savedDenied]);
  const policyChanged = !sameSet(denied, group.deniedClassifications);
  return (
    <Card labelledBy={headingId}>
      {renaming ? (
        <NameForm
          label="グループの新しい名前"
          submitLabel="変更"
          initial={group.name}
          onSubmit={(name) => t.call("souieba_app_group", { action: "rename", groupId: group.groupId, name }).then(() => setRenaming(false))}
          onCancel={() => setRenaming(false)}
        />
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 id={headingId} className="m-0 flex flex-wrap items-center gap-2 text-lg font-bold">
            {group.name} <Badge tone={owner ? "ok" : "info"}>{ROLE_LABEL[group.role]}</Badge>
            {group.muted && <Badge tone="warn">ミュート中</Badge>}
          </h3>
          {admin && (
            <Button variant="ghost" onClick={() => setRenaming(true)}>
              名前を変える
            </Button>
          )}
        </div>
      )}
      <div className="mt-2">
        <ErrorNotice error={error} />
      </div>

      <div className="mt-4">
        <SwitchField
          checked={group.muted}
          onChange={(v) => void call({ action: v ? "mute" : "unmute" })}
          label="ミュート"
          description="ミュート中は、このグループ宛ての近況を受け取りません。メンバーのままです。"
        />
      </div>

      <h4 className="mt-5 mb-1 text-[15px] font-bold">メンバー（{group.members.length}）</h4>
      <ul className="m-0 flex list-none flex-col divide-y divide-line p-0">
        {group.members.map((m) => {
          const self = m.personId === snap.me.personId;
          // オーナーはだれでも（自分以外）、管理者はメンバーだけを外せる
          const canRemove = !self && m.role !== "owner" && (owner || (admin && m.role === "member"));
          return (
            <li key={m.personId} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <div className="flex items-center gap-2">
                <PersonName displayName={self ? `${m.displayName}（あなた）` : m.displayName} handle={m.handle} />
                {m.role !== "member" && <Badge tone={m.role === "owner" ? "ok" : "info"}>{ROLE_LABEL[m.role]}</Badge>}
              </div>
              <div className="flex flex-wrap gap-2">
                {owner && !self && m.role === "member" && (
                  <Button variant="secondary" disabled={busy} onClick={() => call({ action: "set_role", personId: m.personId, role: "admin" })}>
                    管理者にする
                  </Button>
                )}
                {owner && !self && m.role === "admin" && (
                  <Button variant="secondary" disabled={busy} onClick={() => call({ action: "set_role", personId: m.personId, role: "member" })}>
                    メンバーに戻す
                  </Button>
                )}
                {owner && !self && (
                  <ConfirmButton
                    label="オーナーを譲る"
                    title={`${m.displayName} さんにオーナーを譲りますか`}
                    description="あなたは管理者になります。元に戻すには、新しいオーナーに譲り返してもらう必要があります。"
                    confirmLabel="譲る"
                    triggerVariant="ghost"
                    onConfirm={() => t.call("souieba_app_group", { action: "set_role", groupId: group.groupId, personId: m.personId, role: "owner" }).then(refresh)}
                  />
                )}
                {canRemove && (
                  <ConfirmButton
                    label="外す"
                    title={`${m.displayName} さんをグループから外しますか`}
                    description="このグループ経由の近況が届かなくなります。"
                    confirmLabel="外す"
                    triggerVariant="ghost"
                    onConfirm={() => t.call("souieba_app_group", { action: "remove_member", groupId: group.groupId, personId: m.personId }).then(refresh)}
                  />
                )}
              </div>
            </li>
          );
        })}
      </ul>

      {admin && (
        <details className="mt-5 rounded-lg border border-line px-4 py-2">
          <summary className="min-h-11 cursor-pointer py-2 text-[15px] font-semibold">メンバーを招待</summary>
          <div className="flex flex-col gap-5 pb-3">
            <InviteFriends group={group} />
            <section aria-labelledby={`${headingId}-link`} className="flex flex-col gap-2">
              <h5 id={`${headingId}-link`} className="m-0 text-[15px] font-bold">
                招待リンク
              </h5>
              <InviteCard kind="group" groupId={group.groupId} />
            </section>
          </div>
        </details>
      )}

      {admin && (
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
            <Button variant="secondary" busy={busy} disabled={!policyChanged} onClick={() => call({ action: "set_policy", deniedClassifications: denied })}>
              方針を保存
            </Button>
          </div>
        </Fieldset.Root>
      )}

      <div className="mt-5 border-t border-line pt-4">
        <ConfirmButton
          label={owner ? "グループを閉じる" : "グループを抜ける"}
          title={owner ? `「${group.name}」を閉じますか` : `「${group.name}」を抜けますか`}
          description={
            owner
              ? "あなたはオーナーなので、抜けるとグループは閉じ、全員が抜けます。グループを残したいときは、先にほかのメンバーにオーナーを譲ってください。"
              : "このグループ経由の近況が届かなくなり、あなたの近況もこのグループには届きません。"
          }
          confirmLabel={owner ? "閉じる" : "抜ける"}
          onConfirm={() => t.call("souieba_app_group", { action: "leave", groupId: group.groupId }).then(refresh)}
        />
      </div>
    </Card>
  );
}

/** フレンドをグループに直接招待する。相手の「届いた招待」に出て、相手が参加を押すと入る */
function InviteFriends({ group }: { group: Group }) {
  const { t, snap } = useSettings();
  const { busy, error, run } = useAction();
  const members = new Set(group.members.map((m) => m.personId));
  const friends = snap.connections.filter((c) => c.status === "accepted" && !members.has(c.personId));
  const sent = new Map(snap.invites.filter((i) => i.kind === "group" && i.groupId === group.groupId && i.inviteeId).map((i) => [i.inviteeId!, i.inviteId]));
  const headingId = `grp-${group.groupId}-friends`;
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h5 id={headingId} className="m-0 text-[15px] font-bold">
        フレンドを招待
      </h5>
      {friends.length === 0 ? (
        <p className="m-0 text-[15px] text-muted">招待できるフレンドがいません。まだ登録していない人には、下の招待リンクを渡してください。</p>
      ) : (
        <ul className="m-0 flex list-none flex-col divide-y divide-line p-0">
          {friends.map((f) => {
            const inviteId = sent.get(f.personId);
            return (
              <li key={f.personId} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <PersonName displayName={f.displayName} handle={f.handle} />
                {inviteId ? (
                  <span className="flex flex-wrap items-center gap-2">
                    <Badge>招待済み</Badge>
                    <Button variant="ghost" disabled={busy} onClick={() => run(() => t.call("souieba_app_invite", { action: "revoke", inviteId }))}>
                      取り消す
                    </Button>
                  </span>
                ) : (
                  <Button
                    variant="secondary"
                    disabled={busy}
                    onClick={() => run(() => t.call("souieba_app_invite", { action: "create", kind: "group", groupId: group.groupId, inviteeId: f.personId }))}
                  >
                    招待する
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <ErrorNotice error={error} />
    </section>
  );
}
