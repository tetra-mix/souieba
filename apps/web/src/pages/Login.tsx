import { useState } from "react";
import { takeNext } from "../lib/api.ts";
import { loginWithPasskey, passkeySupported } from "../lib/passkey.ts";
import { navigate } from "../lib/router.ts";
import { Button, Card, ErrorNotice, Link, Notice, PageTitle } from "../ui/kit.tsx";

export function Login({ reason }: { reason?: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  return (
    <>
      <PageTitle lead="この端末かスマートフォンの Passkey でログインします。">ログイン</PageTitle>
      {reason && (
        <div className="mb-4">
          <Notice>{reason}</Notice>
        </div>
      )}
      <Card>
        <div className="flex flex-col gap-5">
          {!passkeySupported() && <Notice tone="warn">このブラウザでは Passkey を使えません。最新のブラウザでお試しください。</Notice>}
          <ErrorNotice error={error} />
          <Button
            busy={busy}
            busyLabel="Passkey を確かめています…"
            disabled={!passkeySupported()}
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                await loginWithPasskey();
                navigate(takeNext(), true);
              } catch (e) {
                setError(e);
              } finally {
                setBusy(false);
              }
            }}
          >
            Passkey でログイン
          </Button>
        </div>
      </Card>
      <ul className="mt-6 flex list-none flex-col gap-2 p-0 text-[15px] text-muted">
        <li>
          はじめてなら <Link href="/signup">登録</Link>
        </li>
        <li>
          Passkey を失くしたら <Link href="/recover">メールで復旧</Link>
        </li>
      </ul>
    </>
  );
}
