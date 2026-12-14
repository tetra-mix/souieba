import { and, eq, inArray, isNull } from "drizzle-orm";
import { persons } from "../db/schema.ts";
import { chunks, MAX_BOUND_PARAMS } from "../db/index.ts";
import { randomBytes } from "../lib/crypto.ts";
import { badRequest, conflict, notFound } from "../errors.ts";
import { audit } from "./audit.ts";
import type { Ctx } from "./context.ts";
import { checkName, describeReasons } from "./safety.ts";

export type PersonSummary = { personId: string; displayName: string };

/** ユーザー名: 小文字・数字・_・. の 3〜32 文字。. で始まる・終わる、. が続くのは不可（Discord と同じ形） */
const HANDLE_RE = /^(?!\.)(?!.*\.\.)[a-z0-9_.]{3,32}(?<!\.)$/;
/** 運営や機能と紛らわしい名前は使わせない */
const RESERVED_HANDLES = new Set(["admin", "administrator", "root", "system", "souieba", "support", "help", "official", "staff", "moderator", "everyone", "here", "null", "undefined", "me", "you"]);

/** 入力のユーザー名をそろえる（先頭の @ を外し、小文字にする） */
export function normalizeHandle(raw: string): string {
  return raw.trim().replace(/^@/, "").normalize("NFKC").toLowerCase();
}

export function validHandle(raw: string): string {
  const h = normalizeHandle(raw);
  if (!HANDLE_RE.test(h)) throw badRequest("invalid_handle", "ユーザー名は、小文字の英字・数字・_・. の 3〜32 文字にしてください（. で始めたり終えたり、続けたりはできません）");
  if (RESERVED_HANDLES.has(h) || h.startsWith("souieba")) throw badRequest("handle_reserved", "このユーザー名は使えません");
  return h;
}

/** 登録時の仮のユーザー名（user + 16進8桁）。重なったら引き直す */
export function newHandle(ctx: Ctx): string {
  for (let i = 0; i < 10; i++) {
    const h = `user${[...randomBytes(4)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
    if (!ctx.db.select({ id: persons.id }).from(persons).where(eq(persons.handle, h)).get()) return h;
  }
  throw new Error("ユーザー名を決められませんでした");
}

/** ユーザー名で、検索で見つかる人を探す（完全一致だけ。部分一致や表示名では探さない） */
export function findByHandle(ctx: Ctx, raw: string) {
  const h = normalizeHandle(raw);
  if (!HANDLE_RE.test(h)) return undefined;
  const p = ctx.db
    .select()
    .from(persons)
    .where(and(eq(persons.handle, h), isNull(persons.deletedAt)))
    .get();
  return p?.discoverable ? p : undefined;
}

export type FriendRequestPolicy = "everyone" | "groups" | "nobody";

/** 自分のプロフィール（表示名・ユーザー名・検索で見つかるか・フレンド申請を受ける相手）を変える。渡したものだけ変える */
export function updateProfile(
  ctx: Ctx,
  personId: string,
  input: { displayName?: string; handle?: string; discoverable?: boolean; friendRequests?: FriendRequestPolicy; improvementOptIn?: boolean },
) {
  const set: Partial<typeof persons.$inferInsert> = {};
  if (input.displayName !== undefined) set.displayName = validDisplayName(input.displayName);
  if (input.handle !== undefined) {
    const h = validHandle(input.handle);
    const taken = ctx.db.select({ id: persons.id }).from(persons).where(eq(persons.handle, h)).get();
    if (taken && taken.id !== personId) throw conflict("handle_taken", "このユーザー名は使われています");
    set.handle = h;
  }
  if (input.discoverable !== undefined) set.discoverable = input.discoverable;
  if (input.friendRequests !== undefined) set.friendRequests = input.friendRequests;
  // 「改善に協力する」。オフにしたら、それ以降の近況は分析用の記録に残さない（それまでの分は消さない）
  if (input.improvementOptIn !== undefined) set.improvementOptIn = input.improvementOptIn;
  if (Object.keys(set).length > 0) {
    ctx.db.update(persons).set(set).where(eq(persons.id, personId)).run();
    audit(ctx, { actorId: personId, action: "person.update", target: personId, reason: Object.keys(set).join(",") });
  }
  return profileOf(ctx, personId);
}

export function profileOf(ctx: Ctx, personId: string) {
  const p = requirePerson(ctx, personId);
  return {
    personId: p.id,
    displayName: p.displayName,
    handle: p.handle,
    discoverable: p.discoverable,
    friendRequests: p.friendRequests,
    improvementOptIn: p.improvementOptIn,
  };
}

/** 表示名とユーザー名（相手を見せるとき） */
export function handles(ctx: Ctx, ids: Iterable<string>): Map<string, string | null> {
  const out = new Map<string, string | null>();
  for (const part of chunks([...new Set(ids)], MAX_BOUND_PARAMS - 1)) {
    if (part.length === 0) continue;
    for (const r of ctx.db.select({ id: persons.id, handle: persons.handle }).from(persons).where(inArray(persons.id, part)).all()) out.set(r.id, r.handle);
  }
  return out;
}

export function validDisplayName(raw: string): string {
  const r = checkName(raw);
  if (!r.ok) throw badRequest("invalid_display_name", `表示名に使えないものが含まれています（${describeReasons(r.reasons)}）`);
  return r.text;
}

export function getPerson(ctx: Ctx, personId: string) {
  return ctx.db.select().from(persons).where(and(eq(persons.id, personId), isNull(persons.deletedAt))).get();
}

export function requirePerson(ctx: Ctx, personId: string) {
  const p = getPerson(ctx, personId);
  if (!p) throw notFound("相手");
  return p;
}

/** 削除済みを除いた表示名。ID の並びは保たない */
export function displayNames(ctx: Ctx, ids: Iterable<string>): Map<string, string> {
  const out = new Map<string, string>();
  for (const part of chunks([...new Set(ids)], MAX_BOUND_PARAMS - 1)) {
    if (part.length === 0) continue;
    const rows = ctx.db
      .select({ id: persons.id, displayName: persons.displayName })
      .from(persons)
      .where(and(inArray(persons.id, part), isNull(persons.deletedAt)))
      .all();
    for (const r of rows) out.set(r.id, r.displayName);
  }
  return out;
}

export function summaries(ctx: Ctx, ids: Iterable<string>): PersonSummary[] {
  const names = displayNames(ctx, ids);
  return [...names].map(([personId, displayName]) => ({ personId, displayName })).sort((a, b) => a.displayName.localeCompare(b.displayName, "ja"));
}
