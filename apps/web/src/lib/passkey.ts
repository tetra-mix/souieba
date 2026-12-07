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

/** Passkey を作ってサーバに登録する（新規登録・復旧・追加） */
export async function registerPasskey(extra: { displayName?: string; passkeyName?: string } = {}) {
  const { options } = await api<{ options: Parameters<typeof startRegistration>[0]["optionsJSON"] }>("POST", "/api/passkey/register/options", {});
  let response;
  try {
    response = await startRegistration({ optionsJSON: options });
  } catch (e) {
    explain(e);
  }
  return api<{ purpose: string }>("POST", "/api/passkey/register/verify", { response, ...extra });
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
