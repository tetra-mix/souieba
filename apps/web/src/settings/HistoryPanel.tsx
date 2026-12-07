import { useEffect, useState } from "react";
import { Badge, Card, ErrorNotice, Loading, formatDate } from "../ui/kit.tsx";
import { useSettings } from "./context.tsx";
import type { History } from "./types.ts";

/** 送った近況。設定を読み直したとき（ほかのタブの操作のあと）にも読み直す */
export function HistoryPanel() {
  const { t, snap } = useSettings();
  const [history, setHistory] = useState<History | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    let live = true;
    t.call<History>("souieba_app_history").then(
      (h) => {
        if (!live) return;
        setHistory(h);
        setError(null);
      },
      (e) => live && setError(e),
    );
    return () => {
      live = false;
    };
  }, [t, snap]);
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
