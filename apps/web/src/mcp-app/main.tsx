import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { HostBridge } from "./bridge.ts";
import { SettingsApp } from "../settings/SettingsApp.tsx";
import type { Transport } from "../settings/types.ts";
import { ErrorNotice, Loading } from "../ui/kit.tsx";
import "../styles.css";

const bridge = new HostBridge();

function App() {
  const [transport, setTransport] = useState<Transport | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    bridge.initialize().then(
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
  }, []);
  return (
    <main className="p-4">
      {error ? <ErrorNotice error={error} /> : transport ? <SettingsApp transport={transport} /> : <Loading label="接続しています…" />}
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
