/**
 * OAuth の同意画面（/oauth/authorize）。AI ホストが Souieba の MCP に接続するときに開く。
 * 要求の検証（クライアント・redirect_uri・PKCE・resource）と認可コードの発行はサーバが行い、
 * この画面は内容を見せて、本人が選んだ権限を送るだけ。
 */
import { Form } from "@base-ui/react/form";
import { Fieldset } from "@base-ui/react/fieldset";
import { useEffect, useMemo, useState } from "react";
import { type Me, api, rememberNext } from "../lib/api.ts";
import { navigate } from "../lib/router.ts";
import { Button, Card, CheckboxField, ErrorNotice, Loading, Notice, PageTitle } from "../ui/kit.tsx";

type Check =
  | { redirect: string }
  | { client: { id: string; name: string }; redirectHost: string; redirectApp?: boolean; scopes: { scope: string; label: string; write: boolean }[] };

const PARAM_NAMES = ["response_type", "client_id", "redirect_uri", "scope", "state", "code_challenge", "code_challenge_method", "resource"] as const;

function readParams() {
  const q = new URLSearchParams(window.location.search);
  const out: Record<string, string> = {};
  for (const k of PARAM_NAMES) {
    const v = q.get(k);
    if (v !== null) out[k] = v;
  }
  return out;
}

export function Authorize({ me }: { me: Me | null }) {
  const params = useMemo(readParams, []);
  const [check, setCheck] = useState<Check | null>(null);
  const [errorRedirect, setErrorRedirect] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<"approve" | "deny" | null>(null);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    api<Check>("POST", "/api/oauth/check", { params }).then(
      (r) => {
        if ("redirect" in r) {
          // 要求に誤りがあった。だれでもクライアントを登録できるので、自動では戻らず、本人が押したときだけ戻る
          setErrorRedirect(r.redirect);
          return;
        }
        setCheck(r);
        setChosen(new Set(r.scopes.map((s) => s.scope)));
      },
      (e) => setLoadError(e),
    );
  }, [params]);

  if (loadError) {
    return (
      <>
        <PageTitle>接続できません</PageTitle>
        <ErrorNotice error={loadError} />
        <p className="mt-4 text-[15px] text-muted">AI ホストの画面に戻り、接続をやり直してください。</p>
      </>
    );
  }
  if (errorRedirect) {
    const u = new URL(errorRedirect);
    return (
      <>
        <PageTitle>接続できません</PageTitle>
        <Notice tone="warn">
          <p>
            AI ホストからの接続の要求に誤りがありました（{u.searchParams.get("error_description") ?? u.searchParams.get("error") ?? "不明なエラー"}）。
          </p>
        </Notice>
        <div className="mt-6 flex flex-wrap items-center gap-3">
          <Button variant="secondary" onClick={() => window.location.replace(errorRedirect)}>
            {u.host || u.protocol} に戻る
          </Button>
        </div>
      </>
    );
  }
  if (!check || "redirect" in check) return <Loading />;

  if (!me) {
    return (
      <>
        <PageTitle lead={`「${check.client.name}」が Souieba への接続を求めています。`}>ログインして続ける</PageTitle>
        <Card>
          <div className="flex flex-col gap-4">
            <p className="m-0 text-[15px]">接続を許可するには、先に Souieba にログインしてください。</p>
            <div className="flex flex-wrap gap-3">
              <Button
                onClick={() => {
                  rememberNext(window.location.pathname + window.location.search);
                  navigate("/login");
                }}
              >
                ログイン
              </Button>
              <Button
                variant="secondary"
                onClick={() => {
                  rememberNext(window.location.pathname + window.location.search);
                  navigate("/signup");
                }}
              >
                登録
              </Button>
            </div>
          </div>
        </Card>
      </>
    );
  }

  const read = check.scopes.filter((s) => !s.write);
  const write = check.scopes.filter((s) => s.write);
  const decide = async (approve: boolean) => {
    setBusy(approve ? "approve" : "deny");
    setError(null);
    try {
      const r = await api<{ redirect: string }>("POST", "/api/oauth/decide", { params, approve, scopes: [...chosen] });
      window.location.replace(r.redirect);
    } catch (e) {
      setError(e);
      setBusy(null);
    }
  };
  const toggle = (scope: string, on: boolean) =>
    setChosen((prev) => {
      const next = new Set(prev);
      if (on) next.add(scope);
      else next.delete(scope);
      return next;
    });

  return (
    <>
      <PageTitle lead={`${me.displayName} さんとして接続します。`}>「{check.client.name}」に Souieba を使わせますか</PageTitle>
      <Card>
        <Form
          className="flex flex-col gap-6"
          onSubmit={(e) => {
            e.preventDefault();
            void decide(true);
          }}
        >
          <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[15px]">
            <dt className="text-muted">AI ホスト</dt>
            <dd className="m-0 break-all">
              <span className="font-semibold">{check.client.name}</span>
              <span className="block text-sm text-muted">
                {check.client.id.startsWith("https://")
                  ? `${new URL(check.client.id).host} が公開している情報です`
                  : "名前はアプリの自己申告です。使っている AI ホストから開いたことを確かめてください"}
              </span>
            </dd>
            <dt className="text-muted">戻り先</dt>
            <dd className="m-0">
              <span className="block font-mono text-sm break-all">{check.redirectHost}</span>
              {check.redirectApp && <span className="block text-sm text-muted">この端末に入っているアプリに戻ります。使っている AI ホストのアプリか確かめてください</span>}
            </dd>
          </dl>
          {read.length > 0 && (
            <section aria-labelledby="read-scopes" className="flex flex-col gap-1">
              <h2 id="read-scopes" className="m-0 mb-1 text-[15px] font-bold">読むこと（受け取りに要るので、常に許可します）</h2>
              <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-[15px]">
                {read.map((s) => (
                  <li key={s.scope}>{s.label}</li>
                ))}
              </ul>
            </section>
          )}
          {write.length > 0 && (
            <Fieldset.Root className="m-0 flex flex-col gap-1 border-0 p-0">
              <Fieldset.Legend className="mb-1 text-[15px] font-bold">変えること</Fieldset.Legend>
              {write.map((s) => (
                <CheckboxField key={s.scope} checked={chosen.has(s.scope)} onChange={(v) => toggle(s.scope, v)} label={s.label} />
              ))}
            </Fieldset.Root>
          )}
          <Notice>
            <p>
              「変えること」を許可すると、AI はあなたの頼みで、共有の設定・フレンド・グループをすぐに変えられます。変えた内容は設定画面で確かめられます。接続はアカウントの画面からいつでも取り消せます。
            </p>
          </Notice>
          {chosen.size === 0 && <Notice tone="warn">許可する項目を1つ以上選んでください。</Notice>}
          <ErrorNotice error={error} />
          <div className="flex flex-wrap gap-3">
            <Button type="submit" busy={busy === "approve"} busyLabel="許可しています…" disabled={chosen.size === 0 || busy !== null}>
              許可する
            </Button>
            <Button type="button" variant="secondary" busy={busy === "deny"} busyLabel="拒否しています…" disabled={busy !== null} onClick={() => void decide(false)}>
              拒否する
            </Button>
          </div>
        </Form>
      </Card>
    </>
  );
}
