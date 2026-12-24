/**
 * ブラウザでの認証。Passkey だけを使う（メール・パスワード・ソーシャルログインは使わない）。
 *  登録: 「Passkey で始める」→ Passkey を作る → アカウントができ、ログインする（表示名はあとで決める）
 *  ログイン: Passkey（discoverable credential。ユーザー名は入れない）
 *  失くしたとき: 別の端末の Passkey（同期された Passkey や、追加しておいた Passkey）でログインする。メールでの復旧はない
 * 途中の状態（WebAuthn のチャレンジ・作る予定のアカウント ID）は auth_flows に置き、ブラウザには推測できない ID だけを Cookie で渡す。
 */
import {
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { and, eq, ne } from "drizzle-orm";
import { authFlows, passkeys, webSessions } from "../db/schema.ts";
import { fromB64url, b64url, newId, newSecret, sha256 } from "../lib/crypto.ts";
import { DAY_MS, MINUTE_MS, isoAfter } from "../lib/time.ts";
import { ApiError, badRequest, forbidden, notFound, unauthorized } from "../errors.ts";
import { activeAccount, countAccounts, createAccount, personOfAccount } from "../services/account.ts";
import { recordActivity } from "../services/activity.ts";
import { audit } from "../services/audit.ts";
import type { Ctx } from "../services/context.ts";
import { isInviteUsable, usableInviteId } from "../services/invites.ts";
import { checkName } from "../services/safety.ts";

const FLOW_TTL_MS = 15 * MINUTE_MS;
export const SESSION_TTL_MS = 7 * DAY_MS;
/** アカウントの削除など、取り消せない操作の前に求めるログインの新しさ */
export const RECENT_LOGIN_MS = 10 * MINUTE_MS;
const MAX_PASSKEYS = 10;
/** 登録で表示名を決めなかったときの名前。あとでアカウントの画面から変えられる */
export const DEFAULT_DISPLAY_NAME = "名前未設定";

// ---- 登録 ----

/**
 * 招待制のとき、招待が要るか。まだ誰もいないとき（最初の1人）は要らない。
 * 最初の1人は誰でもなれるので、invite にするのは、自分のアカウントを作ってからにする
 */
function inviteRequired(ctx: Ctx): boolean {
  return ctx.config.registration === "invite" && countAccounts(ctx) > 0;
}

function checkRegistrationOpen(ctx: Ctx) {
  if (ctx.config.registration === "closed") throw forbidden("現在、新規登録を受け付けていません");
  if (countAccounts(ctx) >= ctx.config.maxAccounts) throw forbidden("Beta の登録が上限に達しました");
}

/** 新規登録を始める。作る予定のアカウント ID で flow を作り、Passkey を作るための options を返す */
export async function signupOptions(ctx: Ctx, input: { inviteCode?: string }) {
  checkRegistrationOpen(ctx);
  let inviteId: string | null = null;
  if (input.inviteCode) inviteId = await usableInviteId(ctx, input.inviteCode).catch(() => null);
  if (inviteRequired(ctx) && !inviteId) throw forbidden("Beta の登録は招待リンクからだけ行えます");
  const flow = await createFlow(ctx, { kind: "register", purpose: "signup", accountId: newId("acc"), inviteId });
  return registrationOptions(ctx, { flowToken: flow.flowToken });
}

async function createFlow(
  ctx: Ctx,
  f: { kind: "register" | "authenticate"; purpose: "signup" | "add" | "login"; accountId?: string; inviteId?: string | null; challenge?: string },
) {
  const token = newSecret("flw");
  ctx.db
    .insert(authFlows)
    .values({
      idHash: await sha256(token),
      kind: f.kind,
      purpose: f.purpose,
      accountId: f.accountId ?? null,
      inviteId: f.inviteId ?? null,
      challenge: f.challenge ?? null,
      createdAt: ctx.now.toISOString(),
      expiresAt: isoAfter(ctx.now, FLOW_TTL_MS),
    })
    .run();
  return { flowToken: token, purpose: f.purpose };
}

async function readFlow(ctx: Ctx, token: string | undefined, kind: "register" | "authenticate") {
  if (!token) throw unauthorized("手続きの期限が切れました。最初からやり直してください");
  const row = ctx.db
    .select()
    .from(authFlows)
    .where(eq(authFlows.idHash, await sha256(token)))
    .get();
  if (!row || row.kind !== kind || row.expiresAt <= ctx.now.toISOString()) throw unauthorized("手続きの期限が切れました。最初からやり直してください");
  return row;
}

async function deleteFlow(ctx: Ctx, token: string) {
  ctx.db.delete(authFlows).where(eq(authFlows.idHash, await sha256(token))).run();
}

// ---- Passkey ----

function rp(ctx: Ctx) {
  return { rpName: "Souieba", rpID: ctx.config.rpId, origin: ctx.config.publicUrl };
}

export function passkeysOf(ctx: Ctx, accountId: string) {
  return ctx.db.select().from(passkeys).where(eq(passkeys.accountId, accountId)).all();
}

/**
 * Passkey を作るための options。新規は flow から、ログイン中の追加は（flow を作って）セッションのアカウントから。
 * 返した flowToken を Cookie に入れ直す
 */
export async function registrationOptions(ctx: Ctx, opts: { flowToken?: string; sessionAccountId?: string }) {
  let flow: { purpose: "signup" | "add"; accountId: string; inviteId: string | null };
  if (opts.sessionAccountId) {
    flow = { purpose: "add", accountId: opts.sessionAccountId, inviteId: null };
  } else {
    const row = await readFlow(ctx, opts.flowToken, "register");
    if (row.purpose === "login" || !row.accountId) throw unauthorized();
    flow = { purpose: row.purpose, accountId: row.accountId, inviteId: row.inviteId };
    await deleteFlow(ctx, opts.flowToken!);
  }
  const existing = passkeysOf(ctx, flow.accountId);
  if (existing.length >= MAX_PASSKEYS) throw badRequest("limit_reached", "登録できる Passkey の数の上限です。使わないものを削除してください");
  const options = await generateRegistrationOptions({
    rpName: rp(ctx).rpName,
    rpID: rp(ctx).rpID,
    // パスワード管理アプリの一覧に出る名前。メールアドレスは持たないので、表示名（なければ Souieba）にする
    userName: personOfAccount(ctx, flow.accountId)?.displayName ?? "Souieba",
    userID: new TextEncoder().encode(flow.accountId),
    attestationType: "none",
    excludeCredentials: existing.map((p) => ({ id: p.id, transports: JSON.parse(p.transports) as string[] })),
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
    // この端末の Passkey（Mac の Touch ID・iCloud キーチェーン、Windows Hello など）を先に勧める。
    // 指定しないと、ブラウザによっては「スマートフォン（QR コード）」やセキュリティキーの選択が先に出て、Touch ID が見つけにくい。
    // ヒントなので、利用者はほかの種類も選べる
    preferredAuthenticatorType: "localDevice",
  });
  const next = await createFlow(ctx, {
    kind: "register",
    purpose: flow.purpose,
    accountId: flow.accountId,
    inviteId: flow.inviteId,
    challenge: options.challenge,
  });
  return { options, flowToken: next.flowToken, purpose: flow.purpose };
}

/**
 * Passkey の登録を確かめる。新規なら同時にアカウントを作る（表示名は任意）。成功したらログインしたアカウントを返す
 */
export async function verifyRegistration(
  ctx: Ctx,
  input: { flowToken?: string; response: RegistrationResponseJSON; displayName?: string; passkeyName?: string; sessionAccountId?: string },
) {
  const flow = await readFlow(ctx, input.flowToken, "register");
  if (!flow.challenge || !flow.accountId) throw unauthorized();
  if (flow.purpose === "add" && flow.accountId !== input.sessionAccountId) throw unauthorized();
  // 1回しか使えないよう、確かめる前に消す
  await deleteFlow(ctx, input.flowToken!);
  let verification;
  try {
    verification = await verifyRegistrationResponse({
      response: input.response,
      expectedChallenge: flow.challenge,
      expectedOrigin: rp(ctx).origin,
      expectedRPID: rp(ctx).rpID,
      requireUserVerification: true,
    });
  } catch {
    throw badRequest("passkey_failed", "Passkey を確認できませんでした。もう一度お試しください");
  }
  if (!verification.verified) throw badRequest("passkey_failed", "Passkey を確認できませんでした。もう一度お試しください");
  const info = verification.registrationInfo;
  if (ctx.db.select({ id: passkeys.id }).from(passkeys).where(eq(passkeys.id, info.credential.id)).get()) {
    throw badRequest("passkey_exists", "この Passkey は登録済みです");
  }

  const accountId = flow.accountId;
  let personId: string;
  if (flow.purpose === "signup") {
    checkRegistrationOpen(ctx);
    const inviteId = flow.inviteId && isInviteUsable(ctx, flow.inviteId) ? flow.inviteId : null;
    if (inviteRequired(ctx) && !inviteId) {
      throw forbidden("招待リンクが使えなくなりました。招待した人に新しいリンクを頼んでください");
    }
    const raw = input.displayName?.trim() ? input.displayName : DEFAULT_DISPLAY_NAME;
    const name = checkName(raw);
    if (!name.ok) throw badRequest("invalid_display_name", "表示名を確かめてください");
    // WebAuthn の userID に使った ID でアカウントを作る
    // 招待リンクからの登録では、招待を1回分使う（受け入れずに登録だけを繰り返せないように）。どの招待から来たかは初期設定でも使う
    personId = createAccount(ctx, name.text, flow.accountId, inviteId).personId;
  } else {
    const account = activeAccount(ctx, accountId);
    const person = account ? personOfAccount(ctx, accountId) : undefined;
    if (!account || !person) throw unauthorized();
    personId = person.id;
  }
  const nameCheck = checkName(input.passkeyName ?? "");
  ctx.db
    .insert(passkeys)
    .values({
      id: info.credential.id,
      accountId,
      publicKey: b64url(info.credential.publicKey),
      counter: info.credential.counter,
      transports: JSON.stringify(info.credential.transports ?? []),
      backedUp: info.credentialBackedUp,
      name: nameCheck.ok ? nameCheck.text : `Passkey（${ctx.now.toISOString().slice(0, 10)}）`,
      createdAt: ctx.now.toISOString(),
    })
    .run();
  audit(ctx, { actorId: personId, action: `passkey.register`, target: accountId, reason: flow.purpose });
  return { accountId, personId, purpose: flow.purpose };
}

export async function authenticationOptions(ctx: Ctx) {
  const options = await generateAuthenticationOptions({ rpID: rp(ctx).rpID, userVerification: "required", allowCredentials: [] });
  const flow = await createFlow(ctx, { kind: "authenticate", purpose: "login", challenge: options.challenge });
  return { options, flowToken: flow.flowToken };
}

export async function verifyAuthentication(ctx: Ctx, input: { flowToken?: string; response: AuthenticationResponseJSON }) {
  const flow = await readFlow(ctx, input.flowToken, "authenticate");
  await deleteFlow(ctx, input.flowToken!);
  const failed = () => new ApiError(401, "passkey_failed", "Passkey でログインできませんでした");
  const pk = ctx.db.select().from(passkeys).where(eq(passkeys.id, input.response.id)).get();
  if (!pk || !flow.challenge) throw failed();
  const account = activeAccount(ctx, pk.accountId);
  const person = account ? personOfAccount(ctx, pk.accountId) : undefined;
  if (!account || !person) throw failed();
  let verification;
  try {
    verification = await verifyAuthenticationResponse({
      response: input.response,
      expectedChallenge: flow.challenge,
      expectedOrigin: rp(ctx).origin,
      expectedRPID: rp(ctx).rpID,
      credential: { id: pk.id, publicKey: fromB64url(pk.publicKey) as Uint8Array<ArrayBuffer>, counter: pk.counter, transports: JSON.parse(pk.transports) },
      requireUserVerification: true,
    });
  } catch {
    throw failed();
  }
  if (!verification.verified) throw failed();
  ctx.db
    .update(passkeys)
    .set({ counter: verification.authenticationInfo.newCounter, lastUsedAt: ctx.now.toISOString() })
    .where(eq(passkeys.id, pk.id))
    .run();
  audit(ctx, { actorId: person.id, action: "session.login", target: account.id });
  return { accountId: account.id, personId: person.id };
}

/** Passkey の追加・削除、アカウントの削除の前に、最近 Passkey でログインしたかを確かめる */
export function requireRecentLogin(ctx: Ctx, session: { createdAt: string }) {
  if (session.createdAt <= new Date(ctx.now.getTime() - RECENT_LOGIN_MS).toISOString()) {
    throw new ApiError(403, "reauthentication_required", "安全のため、Passkey でもう一度ログインしてからやり直してください（ログインから10分以内だけ行えます）");
  }
}

/**
 * Passkey を削除する。失くした端末の Passkey を消すときは、その端末に残ったログインも使えなくしたいので、
 * 今のセッション（currentToken）以外のログインをすべて終わらせる（セッションはどの Passkey で作ったかを持たない）
 */
export async function deletePasskey(ctx: Ctx, accountId: string, personId: string, passkeyId: string, currentToken: string | undefined) {
  const all = passkeysOf(ctx, accountId);
  if (!all.some((p) => p.id === passkeyId)) throw notFound("Passkey");
  if (all.length <= 1) throw badRequest("last_passkey", "最後の Passkey は削除できません。先に別の Passkey を追加してください");
  const keep = currentToken ? await sha256(currentToken) : "";
  ctx.db.transaction(() => {
    ctx.db.delete(passkeys).where(and(eq(passkeys.id, passkeyId), eq(passkeys.accountId, accountId))).run();
    ctx.db.delete(webSessions).where(and(eq(webSessions.accountId, accountId), ne(webSessions.idHash, keep))).run();
  });
  audit(ctx, { actorId: personId, action: "passkey.delete", target: accountId });
}

// ---- セッション ----

export async function createSession(ctx: Ctx, accountId: string) {
  const token = newSecret("ses");
  ctx.db
    .insert(webSessions)
    .values({ idHash: await sha256(token), accountId, createdAt: ctx.now.toISOString(), expiresAt: isoAfter(ctx.now, SESSION_TTL_MS) })
    .run();
  return token;
}

export async function readSession(ctx: Ctx, token: string | undefined) {
  if (!token || !/^ses_[A-Za-z0-9_-]{30,}$/.test(token)) return null;
  const row = ctx.db
    .select()
    .from(webSessions)
    .where(eq(webSessions.idHash, await sha256(token)))
    .get();
  if (!row || row.expiresAt <= ctx.now.toISOString()) return null;
  const account = activeAccount(ctx, row.accountId);
  const person = account ? personOfAccount(ctx, row.accountId) : undefined;
  if (!account || !person) return null;
  recordActivity(ctx, account.id);
  return { accountId: account.id, personId: person.id, createdAt: row.createdAt };
}

export async function deleteSession(ctx: Ctx, token: string | undefined) {
  if (!token) return;
  ctx.db.delete(webSessions).where(eq(webSessions.idHash, await sha256(token))).run();
}
