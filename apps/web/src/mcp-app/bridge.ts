/**
 * MCP Apps（io.modelcontextprotocol/ui）の View 側。ホストとは親ウィンドウとの postMessage の JSON-RPC で話す。
 * ツールの呼び出しはホストが Souieba の MCP サーバへ中継する（この iframe はサーバに直接つながらない）。
 */
import { ApiError } from "../lib/api.ts";
import type { Transport } from "../settings/types.ts";

const PROTOCOL_VERSION = "2026-01-26";

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void };

export class HostBridge {
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private listeners = new Map<string, ((params: unknown) => void)[]>();

  constructor(private readonly target: Window = window.parent) {
    window.addEventListener("message", (e) => {
      // 親（ホスト）からのメッセージだけを受け付ける
      if (e.source !== this.target) return;
      const msg = e.data as { jsonrpc?: string; id?: number; result?: unknown; error?: { message?: string }; method?: string; params?: unknown };
      if (!msg || msg.jsonrpc !== "2.0") return;
      if (typeof msg.id === "number" && this.pending.has(msg.id) && !msg.method) {
        const p = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message ?? "ホストとの通信に失敗しました"));
        else p.resolve(msg.result);
        return;
      }
      if (msg.method) {
        for (const fn of this.listeners.get(msg.method) ?? []) fn(msg.params);
        // ホストからの要求には空の結果を返す（ui/resource-teardown など）
        if (typeof msg.id === "number") this.target.postMessage({ jsonrpc: "2.0", id: msg.id, result: {} }, "*");
      }
    });
  }

  request<T>(method: string, params: unknown, timeoutMs = 30_000): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("ホストからの応答がありませんでした"));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v as T);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.target.postMessage({ jsonrpc: "2.0", id, method, params }, "*");
    });
  }

  notify(method: string, params: unknown) {
    this.target.postMessage({ jsonrpc: "2.0", method, params }, "*");
  }

  on(method: string, fn: (params: unknown) => void) {
    this.listeners.set(method, [...(this.listeners.get(method) ?? []), fn]);
  }

  async initialize(name: string) {
    const r = await this.request<{ hostContext?: { theme?: "light" | "dark" } }>("ui/initialize", {
      appInfo: { name, version: "3.3.0" },
      appCapabilities: {},
      protocolVersion: PROTOCOL_VERSION,
    });
    this.notify("ui/notifications/initialized", {});
    return r;
  }

  /** 主人の発言として会話に送る（主人がボタンを押したときだけ使う）。ホストが断ったら投げる */
  async sendMessage(text: string) {
    const r = await this.request<{ isError?: boolean } | undefined>("ui/message", { role: "user", content: [{ type: "text", text }] });
    if (r?.isError) throw new Error("ホストがメッセージを受け付けませんでした");
  }

  /** 中身の高さが変わったらホストに知らせる（iframe の高さを合わせてもらう） */
  watchSize() {
    let last = 0;
    const send = () => {
      const height = Math.ceil(document.documentElement.scrollHeight);
      if (height === last) return;
      last = height;
      this.notify("ui/notifications/size-changed", { width: Math.ceil(document.documentElement.scrollWidth), height });
    };
    new ResizeObserver(send).observe(document.documentElement);
    send();
  }

  transport(): Transport {
    return {
      kind: "mcp-app",
      call: async <T,>(name: string, args: Record<string, unknown> = {}) => {
        const r = await this.request<{ structuredContent?: { ok: boolean; data?: T; error?: { code?: string; message: string } }; isError?: boolean }>("tools/call", {
          name,
          arguments: args,
        });
        const env = r.structuredContent;
        if (!env?.ok) throw new ApiError(0, env?.error?.code ?? "error", env?.error?.message ?? "操作に失敗しました");
        return env.data as T;
      },
      openLink: (url) => {
        void this.request("ui/open-link", { url }).catch(() => undefined);
      },
    };
  }
}
