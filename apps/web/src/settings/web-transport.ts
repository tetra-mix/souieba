import { api } from "../lib/api.ts";
import type { Transport } from "./types.ts";

/** Web の設定画面。Passkey でログインした本人として /api/app/call を呼ぶ */
export const webTransport: Transport = {
  kind: "web",
  call: <T,>(name: string, args: Record<string, unknown> = {}) => api<T>("POST", "/api/app/call", { name, arguments: args }),
  openLink: (url) => window.open(url, "_blank", "noopener,noreferrer"),
};
