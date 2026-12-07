/**
 * ブラウザでの認証。Passkey を優先し、メールは初回登録と復旧の確認にだけ使う（ソーシャルログインは使わない）。
 *  登録: メール → 確認コード → Passkey を作る → アカウントができ、ログインする
 *  ログイン: Passkey（discoverable credential。ユーザー名は入れない）
 *  復旧: メール → 確認コード → 新しい Passkey を作る
 * 途中の状態（確認済みのメール・WebAuthn のチャレンジ）は auth_flows に置き、ブラウザには推測できない ID だけを Cookie で渡す。
 */
import {
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { and, eq, gt, ne, sql } from "drizzle-orm";
import { authFlows, emailChallenges, passkeys, webSessions } from "../db/schema.ts";
import { fromB64url, b64url, newId, newSecret, numericCode, sha256, timingSafeEqual } from "../lib/crypto.ts";
import { DAY_MS, MINUTE_MS, isoAfter } from "../lib/time.ts";
import { ApiError, badRequest, forbidden, notFound, tooManyRequests, unauthorized } from "../errors.ts";
import { accountByEmail, activeAccount, countAccounts, createAccount, endAgentSessions, personOfAccount } from "../services/account.ts";
import { audit } from "../services/audit.ts";
import type { Ctx } from "../services/context.ts";
import { isInviteUsable, usableInviteId } from "../services/invites.ts";
import { checkName } from "../services/safety.ts";
import type { Mailer } from "./mail.ts";

const CODE_DIGITS = 8;
const CODE_TTL_MS = 10 * MINUTE_MS;
const MAX_CODE_ATTEMPTS = 5;
const MAX_CODES_PER_WINDOW = 3;
const CODE_WINDOW_MS = 15 * MINUTE_MS;
const FLOW_TTL_MS = 15 * MINUTE_MS;
export const SESSION_TTL_MS = 7 * DAY_MS;
/** アカウントの削除など、取り消せない操作の前に求めるログインの新しさ */
export const RECENT_LOGIN_MS = 10 * MINUTE_MS;
const MAX_PASSKEYS = 10;

const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]{1,64}@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;

export function normalizeEmail(raw: string): string {
  const e = raw.trim().normalize("NFKC").toLowerCase();
  if (e.length > 254 || !EMAIL_RE.test(e)) throw badRequest("invalid_email", "メールアドレスの形が正しくありません");
  return e;
}

// ---- メール確認 ----

export async function startEmail(ctx: Ctx, mailer: Mailer, input: { email: string; purpose: "signup" | "recover"; inviteCode?: string }) {
  const email = normalizeEmail(input.email);
  const since = new Date(ctx.now.getTime() - CODE_WINDOW_MS).toISOString();
  const recent =
    ctx.db
      .select({ n: sql<number>`count(*)` })
      .from(emailChallenges)
      .where(and(eq(emailChallenges.email, email), gt(emailChallenges.createdAt, since)))
      .get()?.n ?? 0;
  if (recent >= MAX_CODES_PER_WINDOW) throw tooManyRequests("確認メールの送信が多すぎます。15分ほど待ってからやり直してください");

  if (input.purpose === "signup") {
    if (ctx.config.registration === "closed") throw forbidden("現在、新規登録を受け付けていません");
    if (inviteRequired(ctx, email)) {
      if (!input.inviteCode) throw forbidden("Beta の登録は招待リンクからだけ行えます");
      await usableInviteId(ctx, input.inviteCode);
    }
    if (countAccounts(ctx) >= ctx.config.maxAccounts) throw forbidden("Beta の登録が上限に達しました");
  }

  const existing = accountByEmail(ctx, email);
  const code = numericCode(CODE_DIGITS);
  // 登録済みかどうかを応答から推測されないよう、送るメールの中身だけを変え、応答は同じにする
  let sendCode = true;
  if (input.purpose === "signup" && existing) sendCode = false;
  if (input.purpose === "recover" && !existing) sendCode = false;
  const id = newId("emc");
  ctx.db
    .insert(emailChallenges)
    .values({
      id,
      email,
      purpose: input.purpose,
      // 送らないときは、誰も知らない値のハッシュにする（どのコードでも通らない）
      codeHash: await sha256(sendCode ? `${id}:${code}` : newSecret("x")),
      createdAt: ctx.now.toISOString(),
      expiresAt: isoAfter(ctx.now, CODE_TTL_MS),
    })
    .run();
  const url = ctx.config.publicUrl;
  if (sendCode) {
    await mailer({
      to: email,
      subject: `Souieba の確認コード: ${code}`,
      text: `Souieba の${input.purpose === "signup" ? "登録" : "アカウントの復旧"}の確認コードです。\n\n${code}\n\n10分以内に、開いている画面に入力してください。心当たりがなければ、このメールは破棄してください。\n\n${url}`,
    });
  } else if (input.purpose === "signup") {
    await mailer({
      to: email,
      subject: "Souieba: このメールアドレスは登録済みです",
      text: `このメールアドレスは Souieba に登録済みです。ログインできないときは、ログイン画面の「Passkey を失くした」から復旧してください。\n\n${url}/recover`,
    });
  }
  return { challengeId: id, expiresAt: isoAfter(ctx.now, CODE_TTL_MS) };
}

/** 招待制のとき、招待が要るか。SOUIEBA_SIGNUP_ALLOWLIST のアドレス（最初の運営者など）は要らない */
function inviteRequired(ctx: Ctx, email: string): boolean {
  return ctx.config.registration === "invite" && !ctx.config.signupAllowlist.includes(email);
}

/** 確認コードを確かめ、Passkey の登録へ進む状態（flow）を作る。flow の ID を Cookie に入れる */
export async function verifyEmail(ctx: Ctx, input: { challengeId: string; code: string; inviteCode?: string }) {
  const row = ctx.db.select().from(emailChallenges).where(eq(emailChallenges.id, input.challengeId)).get();
  const invalid = () => badRequest("invalid_code", "確認コードが違うか、期限が切れています");
  if (!row || row.consumedAt || row.expiresAt <= ctx.now.toISOString()) throw invalid();
  if (row.attempts >= MAX_CODE_ATTEMPTS) throw badRequest("too_many_attempts", "確認コードを何度も間違えました。最初からやり直してください");
  ctx.db
    .update(emailChallenges)
    .set({ attempts: row.attempts + 1 })
    .where(eq(emailChallenges.id, row.id))
    .run();
  const code = input.code.replace(/\s|-/g, "");
  if (!/^\d+$/.test(code) || !(await timingSafeEqual(await sha256(`${row.id}:${code}`), row.codeHash))) throw invalid();
  ctx.db.update(emailChallenges).set({ consumedAt: ctx.now.toISOString() }).where(eq(emailChallenges.id, row.id)).run();

  if (row.purpose === "signup") {
    let inviteId: string | null = null;
    if (input.inviteCode) inviteId = await usableInviteId(ctx, input.inviteCode).catch(() => null);
    if (inviteRequired(ctx, row.email) && !inviteId) throw forbidden("招待リンクが使えなくなりました。招待した人に新しいリンクを頼んでください");
    return createFlow(ctx, { kind: "register", purpose: "signup", email: row.email, accountId: newId("acc"), inviteId });
  }
  const account = accountByEmail(ctx, row.email);
  if (!account) throw invalid();
  return createFlow(ctx, { kind: "register", purpose: "recover", accountId: account.id });
}

async function createFlow(
  ctx: Ctx,
  f: { kind: "register" | "authenticate"; purpose: "signup" | "recover" | "add" | "login"; email?: string; accountId?: string; inviteId?: string | null; challenge?: string },
) {
  const token = newSecret("flw");
  ctx.db
    .insert(authFlows)
    .values({
      idHash: await sha256(token),
      kind: f.kind,
      purpose: f.purpose,
      email: f.email ?? null,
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
 * Passkey を作るための options。新規・復旧は flow から、ログイン中の追加は（flow を作って）セッションのアカウントから。
 * 返した flowToken を Cookie に入れ直す
 */
export async function registrationOptions(ctx: Ctx, opts: { flowToken?: string; sessionAccountId?: string }) {
  let flow: { purpose: "signup" | "recover" | "add"; accountId: string; email: string | null; inviteId: string | null };
  if (opts.sessionAccountId) {
    flow = { purpose: "add", accountId: opts.sessionAccountId, email: null, inviteId: null };
  } else {
    const row = await readFlow(ctx, opts.flowToken, "register");
    if (row.purpose === "login" || !row.accountId) throw unauthorized();
    flow = { purpose: row.purpose, accountId: row.accountId, email: row.email, inviteId: row.inviteId };
    await deleteFlow(ctx, opts.flowToken!);
  }
  const existing = passkeysOf(ctx, flow.accountId);
  if (existing.length >= MAX_PASSKEYS) throw badRequest("limit_reached", "登録できる Passkey の数の上限です。使わないものを削除してください");
  const options = await generateRegistrationOptions({
    rpName: rp(ctx).rpName,
    rpID: rp(ctx).rpID,
    userName: flow.email ?? personOfAccount(ctx, flow.accountId)?.displayName ?? "Souieba",
    userID: new TextEncoder().encode(flow.accountId),
    attestationType: "none",
    excludeCredentials: existing.map((p) => ({ id: p.id, transports: JSON.parse(p.transports) as string[] })),
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
  });
  const next = await createFlow(ctx, {
    kind: "register",
    purpose: flow.purpose,
    email: flow.email ?? undefined,
    accountId: flow.accountId,
    inviteId: flow.inviteId,
    challenge: options.challenge,
  });
  return { options, flowToken: next.flowToken, purpose: flow.purpose };
}

/**
 * Passkey の登録を確かめる。新規なら同時にアカウントを作る（表示名が要る）。成功したらログインしたアカウントを返す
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
    if (!flow.email) throw unauthorized();
    if (ctx.config.registration === "closed") throw forbidden("現在、新規登録を受け付けていません");
    if (inviteRequired(ctx, flow.email) && (!flow.inviteId || !isInviteUsable(ctx, flow.inviteId))) {
      throw forbidden("招待リンクが使えなくなりました。招待した人に新しいリンクを頼んでください");
    }
    const name = checkName(input.displayName ?? "");
    if (!name.ok) throw badRequest("invalid_display_name", "表示名を確かめてください");
    // WebAuthn の userID に使った ID でアカウントを作る
    // 招待が要るときは、登録で招待を1回分使う（招待を受け入れずに登録だけを繰り返せないように）
    personId = createAccount(ctx, flow.email, name.text, flow.accountId, flow.inviteId && inviteRequired(ctx, flow.email) ? flow.inviteId : null).personId;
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
  if (flow.purpose === "recover") {
    // 復旧は「Passkey を失くした（または盗まれた）」とき。ほかの Passkey とログイン中のセッションを無効にする
    ctx.db.delete(passkeys).where(and(eq(passkeys.accountId, accountId), ne(passkeys.id, info.credential.id))).run();
    ctx.db.delete(webSessions).where(eq(webSessions.accountId, accountId)).run();
    endAgentSessions(ctx, accountId);
  }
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

export function deletePasskey(ctx: Ctx, accountId: string, personId: string, passkeyId: string) {
  const all = passkeysOf(ctx, accountId);
  if (!all.some((p) => p.id === passkeyId)) throw notFound("Passkey");
  if (all.length <= 1) throw badRequest("last_passkey", "最後の Passkey は削除できません。先に別の Passkey を追加してください");
  ctx.db.delete(passkeys).where(and(eq(passkeys.id, passkeyId), eq(passkeys.accountId, accountId))).run();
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
  return { accountId: account.id, personId: person.id, createdAt: row.createdAt };
}

export async function deleteSession(ctx: Ctx, token: string | undefined) {
  if (!token) return;
  ctx.db.delete(webSessions).where(eq(webSessions.idHash, await sha256(token))).run();
}
