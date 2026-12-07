import { Button, Card, ConfirmButton, ErrorNotice } from "../ui/kit.tsx";
import { useAction, useSettings } from "./context.tsx";
import { InviteCard } from "./InviteCard.tsx";
import { WebOnlyButton } from "./shared.tsx";
import type { Snapshot } from "./types.ts";

export function FriendsPanel() {
  const { t, snap, refresh } = useSettings();
  const { busy, error, run } = useAction();
  const respond = (personId: string, response: string) => run(() => t.call("souieba_app_connection", { personId, response }));
  const sections: [string, Snapshot["connections"]][] = [
    ["届いた申し込み", snap.connections.filter((c) => c.status === "pending" && c.direction === "incoming")],
    ["友だち", snap.connections.filter((c) => c.status === "accepted")],
    ["送った申し込み", snap.connections.filter((c) => c.status === "pending" && c.direction === "outgoing")],
    ["ブロック中", snap.connections.filter((c) => c.status === "blocked")],
  ];
  return (
    <div className="flex flex-col gap-6">
      <InviteCard kind="connection" />
      <ErrorNotice error={error} />
      {sections.map(([title, list]) =>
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
                          {/* AI ホストの中では確認待ちになり、上の「確認待ち」からブラウザで確定する */}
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
                        <WebOnlyButton variant="secondary" label="ブロックを解除" busy={busy} onWeb={() => void respond(c.personId, "unblock")} />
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
