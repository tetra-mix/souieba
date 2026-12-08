import { Form } from "@base-ui/react/form";
import { type ReactNode, useState } from "react";
import { Button, Card, ConfirmButton, ErrorNotice, Notice, TextField } from "../ui/kit.tsx";
import { useAction, useSettings } from "./context.tsx";
import { InviteCard } from "./InviteCard.tsx";
import { PersonName } from "./shared.tsx";
import type { FoundPerson, Snapshot } from "./types.ts";

type Connection = Snapshot["connections"][number];

export function FriendsPanel() {
  const { t, snap, refresh } = useSettings();
  const { busy, error, run } = useAction();
  const respond = (personId: string, response: string) => run(() => t.call("souieba_app_connection", { personId, response }));
  const friends = snap.connections.filter((c) => c.status === "accepted");
  const incoming = snap.connections.filter((c) => c.status === "pending" && c.direction === "incoming");
  const outgoing = snap.connections.filter((c) => c.status === "pending" && c.direction === "outgoing");
  const blocked = snap.connections.filter((c) => c.status === "blocked");

  const blockButton = (c: Connection) => (
    <ConfirmButton
      label="ブロック"
      title={`${c.displayName} さんをブロックしますか`}
      description="相手からの申請と近況が届かなくなり、あなたの近況も届きません。相手には知らされません。"
      confirmLabel="ブロックする"
      triggerVariant="ghost"
      onConfirm={() => t.call("souieba_app_connection", { personId: c.personId, response: "block" }).then(refresh)}
    />
  );

  return (
    <div className="flex flex-col gap-6">
      <AddFriendCard />
      <ErrorNotice error={error} />

      {incoming.length > 0 && (
        <Section id="incoming-h" title={`届いた申請（${incoming.length}）`} list={incoming}>
          {(c) => (
            <>
              <Button disabled={busy} onClick={() => respond(c.personId, "accept")}>
                承認
              </Button>
              <Button variant="secondary" disabled={busy} onClick={() => respond(c.personId, "reject")}>
                拒否
              </Button>
              {blockButton(c)}
            </>
          )}
        </Section>
      )}

      <Section id="friends-h" title={`フレンド（${friends.length}）`} list={friends} empty="まだいません。上の欄にユーザー名を入れて申請してください。">
        {(c) => (
          <>
            <ConfirmButton
              label="フレンドを解除"
              title={`${c.displayName} さんとのフレンドを解除しますか`}
              description="お互いに近況が届かなくなります。もう一度フレンドになるには、申請が必要です。"
              confirmLabel="解除する"
              onConfirm={() => t.call("souieba_app_connection", { personId: c.personId, response: "remove" }).then(refresh)}
            />
            {blockButton(c)}
          </>
        )}
      </Section>

      {outgoing.length > 0 && (
        <Section id="outgoing-h" title={`送った申請（${outgoing.length}）`} list={outgoing}>
          {(c) => (
            <Button variant="secondary" disabled={busy} onClick={() => respond(c.personId, "remove")}>
              取り消す
            </Button>
          )}
        </Section>
      )}

      {blocked.length > 0 && (
        <Section id="blocked-h" title={`ブロック中（${blocked.length}）`} list={blocked}>
          {(c) => (
            <Button variant="secondary" disabled={busy} onClick={() => respond(c.personId, "unblock")}>
              ブロックを解除
            </Button>
          )}
        </Section>
      )}

      <InviteCard kind="connection" />
    </div>
  );
}

function Section({
  id,
  title,
  list,
  empty,
  children,
}: {
  id: string;
  title: string;
  list: Connection[];
  empty?: string;
  children: (c: Connection) => ReactNode;
}) {
  return (
    <Card labelledBy={id}>
      <h3 id={id} className="m-0 mb-2 text-base font-bold">
        {title}
      </h3>
      {list.length === 0 ? (
        <p className="m-0 text-[15px] text-muted">{empty}</p>
      ) : (
        <ul className="m-0 flex list-none flex-col divide-y divide-line p-0">
          {list.map((c) => (
            <li key={c.personId} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <PersonName displayName={c.displayName} handle={c.handle} />
              <div className="flex flex-wrap gap-2">{children(c)}</div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/** ユーザー名（@handle）の完全一致で探して、フレンド申請を送る */
function AddFriendCard() {
  const { t } = useSettings();
  const [handle, setHandle] = useState("");
  const [result, setResult] = useState<{ tone: "ok" | "warn"; text: string } | null>(null);
  const { busy, error, run } = useAction();
  const normalized = handle.trim().replace(/^@/, "");
  return (
    <Card labelledBy="add-friend-h">
      <h3 id="add-friend-h" className="m-0 mb-1 text-base font-bold">
        ユーザー名でフレンドを追加
      </h3>
      <p className="m-0 mb-3 text-[15px] text-muted">相手のユーザー名をそのまま入れてください。相手が承認すると、フレンドになります。</p>
      <Form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          setResult(null);
          void run(async () => {
            const { person } = await t.call<{ person: FoundPerson | null }>("souieba_people_find", { handle: normalized });
            if (!person) return { tone: "warn" as const, text: `@${normalized} さんは見つかりませんでした。ユーザー名を確かめてください。` };
            const name = `${person.displayName}（@${person.handle ?? normalized}）`;
            if (person.friendStatus === "accepted") return { tone: "ok" as const, text: `${name} さんとは、すでにフレンドです。` };
            if (person.friendStatus === "blocked") return { tone: "warn" as const, text: `${name} さんはブロック中です。先にブロックを解除してください。` };
            const r = await t.call<{ status: "pending" | "accepted" }>("souieba_app_connection", { personId: person.personId, response: "request" });
            return r.status === "accepted"
              ? { tone: "ok" as const, text: `${name} さんとフレンドになりました。` }
              : { tone: "ok" as const, text: `${name} さんにフレンド申請を送りました。` };
          }).then((r) => {
            if (!r) return;
            setResult(r);
            if (r.tone === "ok") setHandle("");
          });
        }}
      >
        <TextField
          label="ユーザー名"
          className="min-w-56 flex-1"
          placeholder="@username"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={64}
          value={handle}
          onChange={(e) => {
            setHandle(e.currentTarget.value);
            setResult(null);
          }}
        />
        <Button type="submit" busy={busy} busyLabel="送っています…" disabled={!normalized}>
          フレンド申請を送る
        </Button>
      </Form>
      <div className="mt-3 flex flex-col gap-2 empty:hidden">
        <ErrorNotice error={error} />
        {result && <Notice tone={result.tone}>{result.text}</Notice>}
      </div>
    </Card>
  );
}
