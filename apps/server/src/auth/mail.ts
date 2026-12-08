import type { Config } from "../config.ts";

export type Mail = { to: string; subject: string; text: string };
export type Mailer = (mail: Mail) => Promise<void>;

/**
 * メールの送信。Beta は Resend の HTTP API を使う（Workers から SMTP は使えないため）。
 * log は手元の開発用で、宛先を伏せて本文（確認コード）だけをログに出す
 */
export function createMailer(config: Config, log: (line: Record<string, unknown>) => void, fetcher: typeof fetch = fetch): Mailer {
  const mail = config.mail;
  if (mail.kind === "log") {
    return async (m) => log({ level: "info", msg: "mail (dev)", subject: m.subject, text: m.text });
  }
  return async (m) => {
    const res = await fetcher("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${mail.apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ from: mail.from, to: [m.to], subject: m.subject, text: m.text }),
    });
    if (!res.ok) {
      // 宛先・本文はログに出さない
      log({ level: "error", msg: "mail failed", status: res.status });
      throw new Error("mail_failed");
    }
  };
}
