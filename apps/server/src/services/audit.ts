import { auditEvents } from "../db/schema.ts";
import { newId } from "../lib/crypto.ts";
import type { Ctx } from "./context.ts";

/**
 * 監査の記録。本文・トークン・メールアドレス・表示名は入れない（ID と件数と理由のコードだけ）
 */
export function audit(
  ctx: Ctx,
  e: { actorId: string | null; action: string; target?: string | null; decision?: "allow" | "deny" | "info"; reason?: string | null },
): void {
  ctx.db
    .insert(auditEvents)
    .values({
      id: newId("aud"),
      actorId: e.actorId,
      action: e.action,
      target: e.target ?? null,
      decision: e.decision ?? "allow",
      reason: e.reason ?? null,
      requestId: ctx.requestId,
      createdAt: ctx.now.toISOString(),
    })
    .run();
}
