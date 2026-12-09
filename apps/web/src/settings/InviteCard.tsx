import { useState } from "react";
import { Button, Card, ErrorNotice, formatDate } from "../ui/kit.tsx";
import { useAction, useSettings } from "./context.tsx";

/** 招待リンクの作成。リンクは一度だけ表示する（サーバにはハッシュしか残らない） */
export function InviteCard({ kind, groupId }: { kind: "connection" | "group"; groupId?: string }) {
  const { t, snap } = useSettings();
  const [link, setLink] = useState<{ url: string; expiresAt: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const { busy, error, run } = useAction();
  // フレンドへの直接の招待（inviteeId あり）はリンクではないので、ここには出さない
  const open = snap.invites.filter((i) => i.kind === kind && i.inviteeId === null && (kind === "connection" || i.groupId === groupId));
  const body = (
    <>
      <p className="m-0 mb-3 text-[15px] text-muted">
        {kind === "connection"
          ? "まだ Souieba を使っていない人に渡すリンクです。リンクから登録して受け入れた人と、フレンドになります。"
          : "リンクを開いて受け入れた人が、このグループに参加します。"}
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
            run(() =>
              kind === "group"
                ? t.call<{ url: string; expiresAt: string }>("souieba_group_invite", { groupId })
                : t.call<{ url: string; expiresAt: string }>("souieba_friend_request", { invite: true }),
            ).then(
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
              <Button variant="ghost" disabled={busy} onClick={() => run(() => t.call("souieba_invite_revoke", { inviteId: i.inviteId }))}>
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
        まだ登録していない人を招待
      </h3>
      {body}
    </Card>
  );
}
