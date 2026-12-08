/**
 * 招待の受諾。招待コードは URL の # の後ろにあり、サーバのログやリファラに残らない。
 * 読んだら sessionStorage に移して URL から消す。受け入れはログインした本人がボタンを押したときだけ。
 */
import { useEffect, useState } from "react";
import { type Me, api, pendingInvite, rememberNext } from "../lib/api.ts";
import { navigate } from "../lib/router.ts";
import { Button, Card, ErrorNotice, Loading, Notice, PageTitle, formatDate } from "../ui/kit.tsx";

type Preview = {
  kind: "connection" | "group";
  inviter: { personId: string; displayName: string };
  group: { groupId: string; name: string } | null;
  /** グループのチャンネル。参加すると全部に入る */
  groupProjects: { groupProjectId: string; channelId: string; name: string }[];
  expiresAt: string;
};

function readCode(): string | undefined {
  const hash = window.location.hash.slice(1);
  if (hash) {
    pendingInvite.set(decodeURIComponent(hash));
    history.replaceState(null, "", "/invite");
  }
  return pendingInvite.get();
}

export function Invite({ me }: { me: Me | null }) {
  const [code] = useState(readCode);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (!code) return;
    api<Preview>("POST", "/api/invites/preview", { code }).then(setPreview, (e) => {
      setLoadError(e);
      pendingInvite.clear();
    });
  }, [code]);

  if (!code) {
    return (
      <>
        <PageTitle>招待</PageTitle>
        <Notice tone="warn">招待リンクが見つかりません。届いたリンクをもう一度開いてください。</Notice>
      </>
    );
  }
  if (loadError) {
    return (
      <>
        <PageTitle>招待</PageTitle>
        <ErrorNotice error={loadError} />
      </>
    );
  }
  if (!preview) return <Loading />;

  const isGroup = preview.kind === "group";
  const from = preview.inviter.displayName;
  if (done) {
    return (
      <>
        <PageTitle>{isGroup ? `「${preview.group?.name}」に参加しました` : `${from} さんとつながりました`}</PageTitle>
        <Notice tone="ok">
          <p>
            まだ何も共有されていません。何をだれに届けるかは「共有の設定」で決めます。AI ホスト（Claude・ChatGPT など）にも、アカウントの画面にある MCP の
            URL を追加してください。
          </p>
        </Notice>
        <div className="mt-6 flex flex-wrap gap-3">
          <Button onClick={() => navigate("/settings")}>共有の設定へ</Button>
          <Button variant="secondary" onClick={() => navigate("/account")}>
            アカウントへ
          </Button>
        </div>
      </>
    );
  }

  return (
    <>
      <PageTitle lead={`有効期限: ${formatDate(preview.expiresAt)}`}>
        {isGroup ? `${from} さんから「${preview.group?.name}」への招待` : `${from} さんからの招待`}
      </PageTitle>
      <Card>
        <div className="flex flex-col gap-4">
          <h2 className="m-0 text-lg font-bold">受け入れると</h2>
          <ul className="m-0 flex flex-col gap-2 pl-5 text-[15px]">
            {isGroup ? (
              <>
                <li>グループ「{preview.group?.name}」のメンバーになり、メンバーの表示名が見えるようになります。</li>
                <li>
                  グループのすべてのチャンネルに入ります
                  {preview.groupProjects.length > 0 && <>（{preview.groupProjects.map((p) => `#${p.name}`).join("、")}）</>}
                  。入ったあとで、チャンネルごとにミュートできます。
                </li>
              </>
            ) : (
              <li>{from} さんとフレンドになります。お互いの表示名とユーザー名が見えるようになります。</li>
            )}
            <li>近況は自動では共有されません。届ける相手と内容は、あとで自分で選びます。</li>
          </ul>
          <ErrorNotice error={error} />
          {me ? (
            <div className="flex flex-wrap gap-3">
              <Button
                busy={busy}
                busyLabel="受け入れています…"
                onClick={async () => {
                  setBusy(true);
                  setError(null);
                  try {
                    await api("POST", "/api/invites/accept", { code });
                    pendingInvite.clear();
                    setDone(true);
                  } catch (e) {
                    setError(e);
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                受け入れる
              </Button>
              <Button
                variant="secondary"
                onClick={() => {
                  pendingInvite.clear();
                  navigate("/account");
                }}
              >
                受け入れない
              </Button>
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              <p className="m-0 text-[15px] text-muted">受け入れるには、登録するかログインしてください。</p>
              <div className="flex flex-wrap gap-3">
                <Button
                  onClick={() => {
                    rememberNext("/invite");
                    navigate("/signup");
                  }}
                >
                  登録して受け入れる
                </Button>
                <Button
                  variant="secondary"
                  onClick={() => {
                    rememberNext("/invite");
                    navigate("/login");
                  }}
                >
                  ログインして受け入れる
                </Button>
              </div>
            </div>
          )}
        </div>
      </Card>
    </>
  );
}
