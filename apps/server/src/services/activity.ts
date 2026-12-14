/**
 * 使った日の記録（アクティブな人数を数えるため）。認証が通ったときに、その日の1行だけを残す。
 * 同じ日の2回目以降は何も書かない（主キーが重なるので無視する）
 */
import { activityDays } from "../db/schema.ts";
import type { Ctx } from "./context.ts";

export function recordActivity(ctx: Pick<Ctx, "db" | "now">, accountId: string) {
  ctx.db.insert(activityDays).values({ accountId, day: ctx.now.toISOString().slice(0, 10) }).onConflictDoNothing().run();
}
