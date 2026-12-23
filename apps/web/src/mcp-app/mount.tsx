import { type ReactNode, StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { HostBridge } from "./bridge.ts";
import type { Transport } from "../settings/types.ts";
import { ErrorNotice, Loading } from "../ui/kit.tsx";
import "../styles.css";

const bridge = new HostBridge();

/** ホストとつながってから画面を出す（設定・初期設定で共通） */
export function mount(name: string, render: (transport: Transport, bridge: HostBridge) => ReactNode) {
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <App name={name} render={render} />
    </StrictMode>,
  );
}

function App({ name, render }: { name: string; render: (transport: Transport, bridge: HostBridge) => ReactNode }) {
  const [transport, setTransport] = useState<Transport | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    bridge.initialize(name).then(
      (r) => {
        const theme = r.hostContext?.theme;
        if (theme) document.documentElement.style.colorScheme = theme;
        bridge.on("ui/notifications/host-context-changed", (p) => {
          const t = (p as { theme?: string } | undefined)?.theme;
          if (t === "light" || t === "dark") document.documentElement.style.colorScheme = t;
        });
        bridge.watchSize();
        setTransport(bridge.transport());
      },
      (e) => setError(e),
    );
  }, [name]);
  return <main className="p-4">{error ? <ErrorNotice error={error} /> : transport ? render(transport, bridge) : <Loading label="接続しています…" />}</main>;
}
