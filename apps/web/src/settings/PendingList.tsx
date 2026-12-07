import { Button, Card, ErrorNotice, formatDate } from "../ui/kit.tsx";
import { useAction, useSettings } from "./context.tsx";
import { WebOnlyButton } from "./shared.tsx";

/** 確認待ち（共有を広げる変更・友だちの承認）。確定は Web だけ、取り消しはどこからでも */
export function PendingList() {
  const { t, snap } = useSettings();
  const { busy, error, run } = useAction();
  if (snap.pending.length === 0) return null;
  const decide = (pendingId: string, decision: "apply" | "cancel") => run(() => t.call("souieba_app_decide", { pendingId, decision }));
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
              <WebOnlyButton label="確定" busy={busy} onWeb={() => void decide(p.pendingId, "apply")} />
              <Button variant="secondary" disabled={busy} onClick={() => void decide(p.pendingId, "cancel")}>
                取り消す
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}
