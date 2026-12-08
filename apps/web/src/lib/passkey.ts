import { WebAuthnAbortService, browserSupportsWebAuthn, startAuthentication, startRegistration } from "@simplewebauthn/browser";
import { ApiError, api } from "./api.ts";

export const passkeySupported = () => browserSupportsWebAuthn();

function explain(e: unknown): never {
  if (e instanceof ApiError) throw e;
  const name = (e as { name?: string })?.name;
  if (name === "NotAllowedError" || name === "AbortError") throw new ApiError(0, "cancelled", "Passkey の操作が取り消されたか、時間切れになりました。もう一度お試しください");
  if (name === "InvalidStateError") throw new ApiError(0, "exists", "この端末の Passkey はすでに登録されています");
  throw new ApiError(0, "passkey", "Passkey を使えませんでした。別の端末やブラウザでお試しください");
}

type CreationOptions = Parameters<typeof startRegistration>[0]["optionsJSON"];

async function createAndVerify(optionsPath: string, optionsBody: Record<string, unknown>, extra: { displayName?: string; passkeyName?: string }) {
  WebAuthnAbortService.cancelCeremony();
  const { options } = await api<{ options: CreationOptions }>("POST", optionsPath, optionsBody);
  let response;
  try {
    response = await startRegistration({ optionsJSON: options });
  } catch (e) {
    explain(e);
  }
  return api<{ purpose: string }>("POST", "/api/passkey/register/verify", { response, ...extra });
}

/** Passkey を作って新規登録する。これだけでアカウントができ、ログインする */
export function signupWithPasskey(opts: { inviteCode?: string; displayName?: string } = {}) {
  return createAndVerify("/api/passkey/signup/options", opts.inviteCode ? { inviteCode: opts.inviteCode } : {}, opts.displayName ? { displayName: opts.displayName } : {});
}

/** ログイン中に Passkey を足す（別の端末・パスワード管理アプリ） */
export function addPasskey(extra: { passkeyName?: string } = {}) {
  return createAndVerify("/api/passkey/register/options", {}, extra);
}

export async function loginWithPasskey() {
  WebAuthnAbortService.cancelCeremony();
  const { options } = await api<{ options: Parameters<typeof startAuthentication>[0]["optionsJSON"] }>("POST", "/api/passkey/login/options", {});
  let response;
  try {
    response = await startAuthentication({ optionsJSON: options });
  } catch (e) {
    explain(e);
  }
  return api("POST", "/api/passkey/login/verify", { response });
}
