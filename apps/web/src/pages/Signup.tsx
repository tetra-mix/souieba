/**
 * 新規登録の画面。「Passkey で始める」を押して端末の画面ロック（Touch ID・Face ID・PIN）を通すだけで、アカウントができる。
 * メールアドレス・パスワード・表示名は聞かない（表示名はあとでアカウントの画面から決める）。
 */
import { useState } from "react";
import { ApiError, pendingInvite, takeNext } from "../lib/api.ts";
import { passkeySupported, signupWithPasskey } from "../lib/passkey.ts";
import { navigate } from "../lib/router.ts";
import { Button, Card, ErrorNotice, Link, Notice, PageTitle } from "../ui/kit.tsx";

export function Signup({ registration }: { registration: "open" | "invite" | "closed" }) {
  const inviteCode = pendingInvite.get();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  if (registration === "closed") {
    return (
      <>
        <PageTitle>Souieba をはじめる</PageTitle>
        <Notice tone="warn">いまは新しい登録を受け付けていません。</Notice>
      </>
    );
  }
  if (!passkeySupported()) {
    return (
      <>
        <PageTitle>Souieba をはじめる</PageTitle>
        <Notice tone="warn" title="このブラウザでは Passkey を使えません">
          <p>Souieba は Passkey だけでログインします。最新の Safari・Chrome・Edge・Firefox でお試しください。</p>
        </Notice>
      </>
    );
  }

  return (
    <>
      <PageTitle lead="メールアドレスもパスワードも要りません。この端末の指紋・顔・PIN で Passkey を作ると、すぐに使えます。">Souieba をはじめる</PageTitle>

      {registration === "invite" && !inviteCode && (
        <div className="mb-6">
          <Notice title="いまは招待制です">
            <p>
              友だちから届いた招待リンクを開くと、ここから登録できます。アカウントがあるなら <Link href="/login">ログイン</Link> してください。
            </p>
          </Notice>
        </div>
      )}

      <Card>
        <div className="flex flex-col gap-5">
          <p className="m-0 text-[15px] text-muted">
            Passkey はこの端末と、同期しているパスワード管理アプリ（iCloud キーチェーン・Google パスワードマネージャーなど）に保存されます。メールでの復旧はないので、同期される場所に作るのがおすすめです。
          </p>
          <Notice title="Souieba の改善への協力（Beta）">
            <p>
              Beta の間は、送った近況を本文ごと改善のための記録に残し、運営者が読むことがあります（90日で消えます）。アカウントの画面の「改善に協力する」で、いつでもオフにできます。
            </p>
          </Notice>
          <ErrorNotice error={error} />
          {error instanceof ApiError && error.status === 401 && (
            <p className="m-0 text-sm text-muted">時間が経ちすぎたときは、もう一度ボタンを押してください。</p>
          )}
          <Button
            busy={busy}
            busyLabel="Passkey を作っています…"
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                await signupWithPasskey({ inviteCode });
                navigate(takeNext(inviteCode ? "/invite" : "/account"), true);
              } catch (e) {
                setError(e);
              } finally {
                setBusy(false);
              }
            }}
          >
            Passkey で始める
          </Button>
        </div>
      </Card>

      <p className="mt-6 text-[15px] text-muted">
        アカウントがあるなら <Link href="/login">ログイン</Link>
      </p>
    </>
  );
}
