import { createContext, useCallback, useContext, useState } from "react";
import type { Snapshot, Transport } from "./types.ts";

export type SettingsCtx = { t: Transport; snap: Snapshot; refresh: () => Promise<void> };
export const SettingsContext = createContext<SettingsCtx | null>(null);
export const useSettings = () => useContext(SettingsContext)!;

/** 操作を1つ走らせ、終わったら全体を読み直す。エラーと送信中の状態を持つ。失敗したら undefined を返す */
export function useAction() {
  const { refresh } = useSettings();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const run = useCallback(
    async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
      setBusy(true);
      setError(null);
      try {
        const r = await fn();
        await refresh();
        return r;
      } catch (e) {
        setError(e);
        return undefined;
      } finally {
        setBusy(false);
      }
    },
    [refresh],
  );
  return { busy, error, run, setError };
}
