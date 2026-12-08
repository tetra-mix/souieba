import { Form } from "@base-ui/react/form";
import { useState } from "react";
import { type Me, api } from "../lib/api.ts";
import { addPasskey } from "../lib/passkey.ts";
import { navigate } from "../lib/router.ts";
import { Badge, Button, Card, ConfirmButton, ErrorNotice, Notice, PageTitle, TextField, formatDate } from "../ui/kit.tsx";

export function Account({ me, reload }: { me: Me; reload: () => Promise<void> }) {
  return (
    <>
      <PageTitle>アカウント</PageTitle>
      <div className="flex flex-col gap-6">
        {me.displayName === "名前未設定" && (
          <Notice title="表示名を決めてください">
            <p>友だちの AI には、あなたの近況の差出人としてこの名前が見えます。下の「プロフィール」から変えられます。</p>
          </Notice>
        )}
        <ConnectCard mcpUrl={me.mcpUrl} hasHosts={me.agentConnections.length > 0} />
        <ProfileCard me={me} reload={reload} />
        <PasskeysCard me={me} reload={reload} />
        <HostsCard me={me} reload={reload} />
        <DataCard me={me} />
      </div>
    </>
  );
}

function ConnectCard({ mcpUrl, hasHosts }: { mcpUrl: string; hasHosts: boolean }) {
  const [copied, setCopied] = useState(false);
  return (
    <Card labelledBy="connect-h">
      <h2 id="connect-h" className="m-0 text-lg font-bold">
        AI ホストにつなぐ
      </h2>
      <p className="mt-2 mb-4 text-[15px] text-muted">
        Claude・ChatGPT・VS Code などの「カスタムコネクタ」や「MCP サーバの追加」に、この URL を入れてください。接続するときに、この画面で許可を求められます。
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <code className="min-h-11 flex-1 rounded-lg border border-line bg-subtle px-3 py-2.5 font-mono text-sm break-all">{mcpUrl}</code>
        <Button
          variant="secondary"
          onClick={async () => {
            await navigator.clipboard.writeText(mcpUrl).catch(() => undefined);
            setCopied(true);
            setTimeout(() => setCopied(false), 2500);
          }}
        >
          {copied ? "コピーしました" : "コピー"}
        </Button>
      </div>
      <p role="status" className="sr-only">
        {copied ? "URL をコピーしました" : ""}
      </p>
      {!hasHosts && (
        <div className="mt-4">
          <Notice>まだ AI ホストがつながっていません。</Notice>
        </div>
      )}
    </Card>
  );
}

function ProfileCard({ me, reload }: { me: Me; reload: () => Promise<void> }) {
  const [name, setName] = useState(me.displayName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [saved, setSaved] = useState(false);
  return (
    <Card labelledBy="profile-h">
      <h2 id="profile-h" className="m-0 mb-4 text-lg font-bold">
        プロフィール
      </h2>
      <Form
        className="flex flex-col gap-4"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          setSaved(false);
          try {
            await api("PATCH", "/api/me", { displayName: name.trim() });
            await reload();
            setSaved(true);
          } catch (err) {
            setError(err);
          } finally {
            setBusy(false);
          }
        }}
      >
        <TextField
          label="表示名"
          value={name}
          maxLength={40}
          required
          autoComplete="nickname"
          onChange={(e) => setName(e.currentTarget.value)}
          description="友だちの AI に、近況の差出人として見える名前です。"
        />
        <ErrorNotice error={error} />
        {saved && <Notice tone="ok">保存しました。</Notice>}
        <div>
          <Button type="submit" busy={busy} busyLabel="保存しています…" disabled={!name.trim() || name.trim() === me.displayName}>
            保存
          </Button>
        </div>
      </Form>
    </Card>
  );
}

function PasskeysCard({ me, reload }: { me: Me; reload: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  return (
    <Card labelledBy="passkeys-h">
      <h2 id="passkeys-h" className="m-0 text-lg font-bold">
        Passkey
      </h2>
      <p className="mt-2 mb-4 text-[15px] text-muted">
        Souieba にはメールでの復旧がありません。Passkey をすべて失くすと、アカウントに戻れなくなります。「同期済み」の Passkey（iCloud キーチェーンなど）があるか、別の端末にも Passkey を作っておいてください。
      </p>
      {!me.passkeys.some((p) => p.backedUp) && me.passkeys.length < 2 && (
        <div className="mb-4">
          <Notice tone="warn">いまの Passkey はこの端末にしかありません。端末を失くすとログインできなくなるので、別の端末の Passkey を追加してください。</Notice>
        </div>
      )}
      <ul className="m-0 mb-4 flex list-none flex-col divide-y divide-line p-0">
        {me.passkeys.map((p) => (
          <li key={p.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
            <div>
              <p className="m-0 font-semibold">
                {p.name} {p.backedUp && <Badge tone="ok">同期済み</Badge>}
              </p>
              <p className="m-0 text-sm text-muted">
                作成 {formatDate(p.createdAt)}・最後に使用 {formatDate(p.lastUsedAt)}
              </p>
            </div>
            {me.passkeys.length > 1 && (
              <ConfirmButton
                label="削除"
                title={`Passkey「${p.name}」を削除しますか`}
                description="この Passkey ではログインできなくなります。"
                confirmLabel="削除する"
                onConfirm={async () => {
                  await api("DELETE", `/api/me/passkeys/${encodeURIComponent(p.id)}`);
                  await reload();
                }}
              />
            )}
          </li>
        ))}
      </ul>
      <ErrorNotice error={error} />
      <Button
        variant="secondary"
        busy={busy}
        busyLabel="Passkey を作っています…"
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            await addPasskey();
            await reload();
          } catch (e) {
            setError(e);
          } finally {
            setBusy(false);
          }
        }}
      >
        Passkey を追加
      </Button>
    </Card>
  );
}

function HostsCard({ me, reload }: { me: Me; reload: () => Promise<void> }) {
  if (me.agentConnections.length === 0) return null;
  return (
    <Card labelledBy="hosts-h">
      <h2 id="hosts-h" className="m-0 text-lg font-bold">
        つながっている AI ホスト
      </h2>
      <ul className="m-0 mt-2 flex list-none flex-col divide-y divide-line p-0">
        {me.agentConnections.map((c) => (
          <li key={c.connectionId} className="flex flex-wrap items-center justify-between gap-3 py-3">
            <div>
              <p className="m-0 font-semibold">{c.clientName}</p>
              <p className="m-0 text-sm text-muted">
                許可 {formatDate(c.createdAt)}・最後に使用 {formatDate(c.lastUsedAt)}・権限 {c.scopes.length} 件
              </p>
            </div>
            <ConfirmButton
              label="接続を取り消す"
              title={`「${c.clientName}」の接続を取り消しますか`}
              description="この AI ホストは Souieba を使えなくなります。通知の購読も止まります。もう一度使うには、接続し直してください。"
              confirmLabel="取り消す"
              onConfirm={async () => {
                await api("DELETE", `/api/me/agent-connections/${encodeURIComponent(c.connectionId)}`);
                await reload();
              }}
            />
          </li>
        ))}
      </ul>
    </Card>
  );
}

function DataCard({ me }: { me: Me }) {
  return (
    <Card labelledBy="data-h">
      <h2 id="data-h" className="m-0 text-lg font-bold">
        データ
      </h2>
      <p className="mt-2 mb-4 text-[15px] text-muted">Souieba に保存しているあなたのデータを JSON で書き出せます。</p>
      <div className="flex flex-wrap gap-3">
        <a
          href="/api/me/export"
          download="souieba-export.json"
          className="inline-flex min-h-11 items-center rounded-lg border border-line bg-surface px-4 text-[15px] font-semibold text-fg no-underline hover:bg-subtle"
        >
          書き出す
        </a>
        {me.recentLogin ? (
          <ConfirmButton
            label="アカウントを削除"
            title="アカウントを削除しますか"
            description={
              <p>
                プロフィール・Passkey・友だち・グループの参加・送った近況・AI ホストの接続をすべて削除します。この操作は取り消せません。
              </p>
            }
            confirmLabel="削除する"
            onConfirm={async () => {
              await api("POST", "/api/me/delete", { confirm: "DELETE" });
              navigate("/", true);
              window.location.reload();
            }}
          />
        ) : (
          <DeleteNeedsLogin />
        )}
      </div>
    </Card>
  );
}

function DeleteNeedsLogin() {
  const [shown, setShown] = useState(false);
  return (
    <div className="flex flex-col gap-2">
      <Button variant="secondary" onClick={() => setShown(true)}>
        アカウントを削除
      </Button>
      {shown && (
        <Notice tone="warn">
          <p>
            安全のため、アカウントの削除はログインしてから10分以内だけ行えます。ログアウトして、Passkey でもう一度ログインしてください。
          </p>
        </Notice>
      )}
    </div>
  );
}
