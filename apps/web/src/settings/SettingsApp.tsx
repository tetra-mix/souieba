/**
 * 共有の設定画面。Web（/settings）と MCP Apps（AI ホストの中の iframe）で同じ画面を使い、
 * サーバとのやりとりだけ Transport で切り替える。
 * 共有設定は保存するとすぐ適用する。保存する前に、届く人と内容（変更前との差分）を見せる。
 */
import { Tabs } from "@base-ui/react/tabs";
import { useCallback, useEffect, useRef, useState } from "react";
import { ErrorNotice, Loading } from "../ui/kit.tsx";
import { SettingsContext } from "./context.tsx";
import { FriendsPanel } from "./FriendsPanel.tsx";
import { GroupsPanel } from "./GroupsPanel.tsx";
import { HistoryPanel } from "./HistoryPanel.tsx";
import { ProjectsPanel } from "./ProjectsPanel.tsx";
import type { Snapshot, Transport } from "./types.ts";

export function SettingsApp({ transport, headingLevel = 1 }: { transport: Transport; headingLevel?: 1 | 2 }) {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [tab, setTab] = useState("projects");
  // 読み直しが重なったときは、最後に始めたものだけを使う（古い結果で新しい結果を上書きしない）
  const seq = useRef(0);
  const refresh = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const s = await transport.call<Snapshot>("souieba_app_snapshot");
      if (mine !== seq.current) return;
      setSnap(s);
      setError(null);
    } catch (e) {
      if (mine === seq.current) setError(e);
    }
  }, [transport]);
  useEffect(() => {
    void refresh();
  }, [refresh]);

  const H = headingLevel === 1 ? "h1" : "h2";
  if (!snap) return error ? <ErrorNotice error={error} /> : <Loading />;
  const incoming = snap.connections.filter((c) => c.status === "pending" && c.direction === "incoming").length;
  const groupInvites = snap.groupInvites.length;

  return (
    <SettingsContext.Provider value={{ t: transport, snap, refresh }}>
      <div className="flex flex-col gap-6">
        <div>
          <H className="m-0 text-2xl font-bold tracking-tight">共有の設定</H>
          <p className="m-0 mt-1 text-[15px] text-muted">何もしなければ、だれにも共有されません。プロジェクトごとに、届ける相手と内容を選びます。</p>
          {transport.kind === "mcp-app" && (
            <button type="button" className="mt-2 min-h-11 cursor-pointer font-semibold text-accent underline underline-offset-4" onClick={() => transport.openLink(snap.webUrl)}>
              ブラウザで開く
            </button>
          )}
        </div>
        <ErrorNotice error={error} />
        <Tabs.Root value={tab} onValueChange={(v) => setTab(String(v))}>
          <Tabs.List aria-label="設定の種類" className="flex flex-wrap gap-1 border-b border-line">
            {[
              ["projects", "プロジェクト"],
              ["friends", incoming ? `フレンド（申請 ${incoming}）` : "フレンド"],
              ["groups", groupInvites ? `グループ（招待 ${groupInvites}）` : "グループ"],
              ["history", "送った近況"],
            ].map(([value, label]) => (
              <Tabs.Tab
                key={value}
                value={value}
                className="-mb-px min-h-11 cursor-pointer border-b-2 border-transparent px-3 text-[15px] font-semibold text-muted data-[active]:border-accent data-[active]:text-fg"
              >
                {label}
              </Tabs.Tab>
            ))}
          </Tabs.List>
          <Tabs.Panel value="projects" className="pt-6">
            <ProjectsPanel />
          </Tabs.Panel>
          <Tabs.Panel value="friends" className="pt-6">
            <FriendsPanel />
          </Tabs.Panel>
          <Tabs.Panel value="groups" className="pt-6">
            <GroupsPanel />
          </Tabs.Panel>
          <Tabs.Panel value="history" className="pt-6">
            <HistoryPanel />
          </Tabs.Panel>
        </Tabs.Root>
      </div>
    </SettingsContext.Provider>
  );
}
