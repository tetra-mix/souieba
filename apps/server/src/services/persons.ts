import { and, eq, inArray, isNull } from "drizzle-orm";
import { persons } from "../db/schema.ts";
import { chunks, MAX_BOUND_PARAMS } from "../db/index.ts";
import { badRequest, notFound } from "../errors.ts";
import type { Ctx } from "./context.ts";
import { checkName, describeReasons } from "./safety.ts";

export type PersonSummary = { personId: string; displayName: string };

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
