import type { ReactNode } from "react";
import { api } from "../lib/api.ts";
import { navigate } from "../lib/router.ts";
import { Link } from "./kit.tsx";
import mark from "./mark.svg";

export function Layout({ children, signedIn, isAdmin, wide }: { children: ReactNode; signedIn: boolean; isAdmin?: boolean; wide?: boolean }) {
  return (
    <div className="flex min-h-dvh flex-col">
      <a href="#main" className="sr-only rounded-md bg-surface px-3 py-2 font-semibold focus:not-sr-only focus:absolute focus:top-2 focus:left-2">
        本文へ移動
      </a>
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-4 px-4 py-3">
          <a
            href="/"
            className="flex items-center gap-2 font-bold text-fg no-underline"
            onClick={(e) => {
              e.preventDefault();
              navigate("/");
            }}
          >
            <img src={mark} alt="" width={28} height={28} />
            Souieba
          </a>
          {signedIn && (
            <nav aria-label="アカウント">
              <ul className="m-0 flex list-none items-center gap-4 p-0 text-[15px]">
                <li>
                  <Link href="/settings">共有の設定</Link>
                </li>
                <li>
                  <Link href="/account">アカウント</Link>
                </li>
                {isAdmin && (
                  <li>
                    <Link href="/admin">管理</Link>
                  </li>
                )}
                <li>
                  <button
                    type="button"
                    className="min-h-11 cursor-pointer font-semibold text-muted underline-offset-4 hover:underline"
                    onClick={async () => {
                      await api("POST", "/api/logout", {}).catch(() => undefined);
                      window.location.assign("/login");
                    }}
                  >
                    ログアウト
                  </button>
                </li>
              </ul>
            </nav>
          )}
        </div>
      </header>
      <main id="main" className={`mx-auto w-full flex-1 px-4 py-8 sm:py-12 ${wide ? "max-w-5xl" : "max-w-xl"}`}>
        {children}
      </main>
      <footer className="border-t border-line py-6 text-center text-sm text-muted">
        <a className="text-muted underline underline-offset-4" href="https://tetra-mix.github.io/souieba/">
          Souieba について
        </a>
      </footer>
    </div>
  );
}
