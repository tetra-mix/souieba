import { StrictMode, useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { type Me, api, getMe, rememberNext } from "./lib/api.ts";
import { navigate, usePath } from "./lib/router.ts";
import { Account } from "./pages/Account.tsx";
import { Admin } from "./pages/Admin.tsx";
import { Authorize } from "./pages/Authorize.tsx";
import { Home } from "./pages/Home.tsx";
import { Invite } from "./pages/Invite.tsx";
import { Login } from "./pages/Login.tsx";
import { Signup } from "./pages/Signup.tsx";
import { Start } from "./pages/Start.tsx";
import { SettingsApp } from "./settings/SettingsApp.tsx";
import { webTransport } from "./settings/web-transport.ts";
import { Layout } from "./ui/Layout.tsx";
import { ErrorNotice, Link, Loading, PageTitle } from "./ui/kit.tsx";
import "./styles.css";

type Config = { registration: "open" | "invite" | "closed"; mcpUrl: string; version: string };

const TITLES: Record<string, string> = {
  "/": "Souieba",
  "/login": "ログイン",
  "/signup": "登録",
  "/invite": "招待",
  "/oauth/authorize": "AI ホストの接続",
  "/account": "アカウント",
  "/start": "はじめる",
  "/settings": "共有の設定",
  "/admin": "管理画面",
};
const NEEDS_LOGIN = new Set(["/account", "/start", "/settings", "/admin"]);

function App() {
  const path = usePath();
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [config, setConfig] = useState<Config | null>(null);
  const [error, setError] = useState<unknown>(null);

  const reload = useCallback(async () => {
    setMe(await getMe());
  }, []);
  useEffect(() => {
    api<Config>("GET", "/api/config").then(setConfig, setError);
  }, []);
  // 画面が変わるたびにログイン状態を読み直す（ログイン・登録・ログアウトの直後）。
  // ログインが要る画面は、読み直した結果を見てからログイン画面へ回す（古い状態で回さない）
  useEffect(() => {
    document.title = path === "/" ? "Souieba" : `${TITLES[path] ?? "ページが見つかりません"} | Souieba`;
    let live = true;
    getMe().then(
      (m) => {
        if (!live) return;
        setMe(m);
        if (m === null && NEEDS_LOGIN.has(path)) {
          rememberNext(path);
          navigate("/login", true);
        }
      },
      (e) => live && setError(e),
    );
    return () => {
      live = false;
    };
  }, [path]);

  if (error) {
    return (
      <Layout signedIn={false}>
        <ErrorNotice error={error} />
      </Layout>
    );
  }
  if (me === undefined || !config) {
    return (
      <Layout signedIn={false}>
        <Loading />
      </Layout>
    );
  }

  const signedIn = me !== null;
  let page;
  switch (path) {
    case "/":
      page = <Home me={me} registration={config.registration} />;
      break;
    case "/login":
      page = <Login />;
      break;
    case "/signup":
      page = <Signup registration={config.registration} />;
      break;
    case "/invite":
      page = <Invite me={me} />;
      break;
    case "/oauth/authorize":
      page = <Authorize me={me} />;
      break;
    case "/account":
      page = me ? <Account me={me} reload={reload} /> : <Loading />;
      break;
    case "/start":
      page = me ? <Start me={me} /> : <Loading />;
      break;
    case "/settings":
      page = me ? <SettingsApp transport={webTransport} /> : <Loading />;
      break;
    case "/admin":
      page = me?.isAdmin ? <Admin /> : <PageTitle>ページが見つかりません</PageTitle>;
      break;
    default:
      page = (
        <>
          <PageTitle>ページが見つかりません</PageTitle>
          <Link href="/">トップへ</Link>
        </>
      );
  }
  return (
    <Layout signedIn={signedIn} isAdmin={me?.isAdmin ?? false} wide={path === "/settings" || path === "/admin"}>
      {page}
    </Layout>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
