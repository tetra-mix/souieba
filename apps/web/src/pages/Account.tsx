import { Form } from "@base-ui/react/form";
import { useState } from "react";
import { type Me, api } from "../lib/api.ts";
import { addPasskey } from "../lib/passkey.ts";
import { navigate } from "../lib/router.ts";
import { Badge, Button, Card, ConfirmButton, ErrorNotice, Notice, PageTitle, RadioGroupField, SwitchField, TextField, formatDate } from "../ui/kit.tsx";

export function Account({ me, reload }: { me: Me; reload: () => Promise<void> }) {
  return (
    <>
      <PageTitle>アカウント</PageTitle>
      <div className="flex flex-col gap-6">
        {me.displayName === "名前未設定" && (
          <Notice title="表示名を決めてください">
            <p>フレンドの AI には、あなたの近況の差出人としてこの名前が見えます。下の「プロフィール」から変えられます。</p>
          </Notice>
        )}
        <ConnectCard mcpUrl={me.mcpUrl} hasHosts={me.agentConnections.length > 0} />
        <ProfileCard me={me} reload={reload} />
        <PasskeysCard me={me} reload={reload} />
        <HostsCard me={me} reload={reload} />
        <ImprovementCard me={me} reload={reload} />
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

type FriendRequests = Me["friendRequests"];
const FRIEND_REQUEST_OPTIONS: { value: FriendRequests; label: string }[] = [
  { value: "everyone", label: "全員" },
  { value: "groups", label: "同じグループのメンバーだけ" },
  { value: "nobody", label: "受けない" },
];
/** 入力のユーザー名から先頭の @ と前後の空白を外す（大文字・小文字はサーバでそろえる） */
const bareHandle = (h: string) => h.trim().replace(/^@/, "");

function ProfileCard({ me, reload }: { me: Me; reload: () => Promise<void> }) {
  const [name, setName] = useState(me.displayName);
  const [handle, setHandle] = useState(me.handle ?? "");
  const [discoverable, setDiscoverable] = useState(me.discoverable);
  const [friendRequests, setFriendRequests] = useState<FriendRequests>(me.friendRequests);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [saved, setSaved] = useState(false);
  // 変えた項目だけ送る
  const patch: Partial<Pick<Me, "displayName" | "handle" | "discoverable" | "friendRequests">> = {};
  if (name.trim() !== me.displayName) patch.displayName = name.trim();
  if (bareHandle(handle) !== (me.handle ?? "")) patch.handle = bareHandle(handle);
  if (discoverable !== me.discoverable) patch.discoverable = discoverable;
  if (friendRequests !== me.friendRequests) patch.friendRequests = friendRequests;
  const changed = Object.keys(patch).length > 0;
  const edit = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setSaved(false);
  };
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
            const p = await api<Pick<Me, "displayName" | "handle" | "discoverable" | "friendRequests">>("PATCH", "/api/me", patch);
            // サーバでそろえた形（小文字など）に合わせる
            setName(p.displayName);
            setHandle(p.handle ?? "");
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
          onChange={(e) => edit(setName)(e.currentTarget.value)}
          description="フレンドの AI に、近況の差出人として見える名前です。"
        />
        <TextField
          label="ユーザー名"
          value={handle}
          maxLength={64}
          required
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          placeholder="username"
          onChange={(e) => edit(setHandle)(e.currentTarget.value)}
          description={
            <>
              フレンドがあなたを追加するときに使う名前です（いまは {me.handle ? `@${me.handle}` : "未設定"}）。小文字の英字・数字・_・. の 3〜32 文字で、ほかの人と重ならないものにしてください。
            </>
          }
        />
        <SwitchField
          checked={discoverable}
          onChange={edit(setDiscoverable)}
          label="ユーザー名で検索したときに見つかる"
          description="オフにすると、ユーザー名を入れてもあなたは見つからず、フレンド申請も届きません。"
        />
        <RadioGroupField legend="フレンド申請を受ける相手" value={friendRequests} onChange={edit(setFriendRequests)} options={FRIEND_REQUEST_OPTIONS} />
        <ErrorNotice error={error} />
        {saved && <Notice tone="ok">保存しました。</Notice>}
        <div>
          <Button type="submit" busy={busy} busyLabel="保存しています…" disabled={!changed || !name.trim() || !bareHandle(handle)}>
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
                description="この Passkey ではログインできなくなります。安全のため、この画面以外でのログイン（ほかの端末・ブラウザ）も終わります。"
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

function ImprovementCard({ me, reload }: { me: Me; reload: () => Promise<void> }) {
  const [error, setError] = useState<unknown>(null);
  const [done, setDone] = useState<string | null>(null);
  const { optIn, records, retentionDays } = me.improvement;
  return (
    <Card labelledBy="improvement-h">
      <h2 id="improvement-h" className="m-0 mb-2 text-lg font-bold">
        改善への協力
      </h2>
      <SwitchField
        checked={optIn}
        onChange={async (v) => {
          setError(null);
          setDone(null);
          try {
            await api("PATCH", "/api/me", { improvementOptIn: v });
            await reload();
            setDone(v ? "オンにしました。これから送る近況を記録します。" : "オフにしました。これから送る近況は記録しません。");
          } catch (e) {
            setError(e);
          }
        }}
        label="改善に協力する"
        description={`オンの間に送った近況は、共有の結果と、だれかに届けた近況の本文を Souieba の改善のための記録に残し、運営者が読むことがあります。記録は ${retentionDays} 日で自動で消えます。オフにすると、それ以降の近況は記録しません。`}
      />
      <p className="mt-3 mb-4 text-sm text-muted">いま残っている記録: {records} 件</p>
      <ErrorNotice error={error} />
      {done && <Notice tone="ok">{done}</Notice>}
      {records > 0 && (
        <div className="mt-2">
          <ConfirmButton
            label="これまでの記録を消す"
            title="改善のための記録を消しますか"
            description={<p>残っている {records} 件の記録をすべて消します。送った近況そのもの（友人に届いたもの）は消えません。</p>}
            confirmLabel="消す"
            onConfirm={async () => {
              const r = await api<{ deleted: number }>("POST", "/api/me/improvement/delete", {});
              await reload();
              setDone(`${r.deleted} 件の記録を消しました。`);
            }}
          />
        </div>
      )}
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
                プロフィール・Passkey・フレンド・グループの参加・送った近況・AI ホストの接続をすべて削除します。この操作は取り消せません。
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
