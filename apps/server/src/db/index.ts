/**
 * DB は Drizzle（drizzle-orm/durable-sqlite）で扱う。
 * Workers では Durable Object の ctx.storage をそのまま、テストでは node:sqlite を同じ形に包んだもの（test/support/node-sqlite.ts）を渡す。
 * どちらも同期 API なので、読んでから書く処理を db.transaction の中でそのまま書ける。
 */
import { sql } from "drizzle-orm";
import { type DrizzleSqliteDODatabase, drizzle } from "drizzle-orm/durable-sqlite";
import { journal, migrations } from "./migrations.gen.ts";
import * as schema from "./schema.ts";

export type DB = DrizzleSqliteDODatabase<typeof schema>;

/** Durable Object の ctx.storage のうち、Drizzle が使う部分 */
export type SqlStorageLike = {
  sql: { exec(query: string, ...bindings: unknown[]): unknown };
  transactionSync<T>(fn: () => T): T;
};

/** Durable Object の SQLite は、1つの文のバインド変数を100個までしか受け付けない（node:sqlite はもっと多い） */
export const MAX_BOUND_PARAMS = 100;

/** 複数行の INSERT や inArray を、バインド変数の上限に収まる大きさに分ける */
export function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export function createDb(storage: SqlStorageLike): DB {
  return drizzle(storage as never, { schema });
}

/**
 * drizzle-kit と同じ表（__drizzle_migrations）に、同じく journal の when を created_at として記録する。
 * hash には SQL のハッシュではなくタグを入れる。適用済みかは created_at だけで判断する
 */
const MIGRATIONS_TABLE = "__drizzle_migrations";

function appliedUntil(db: DB): number | null {
  const exists = db.get<{ name: string }>(sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ${MIGRATIONS_TABLE}`);
  if (!exists) return null;
  const last = db.get<{ created_at: number }>(
    sql`SELECT created_at FROM ${sql.identifier(MIGRATIONS_TABLE)} ORDER BY created_at DESC LIMIT 1`,
  );
  return last ? Number(last.created_at) : 0;
}

function createMigrationsTable(db: DB): void {
  db.run(sql`CREATE TABLE IF NOT EXISTS ${sql.identifier(MIGRATIONS_TABLE)} (id INTEGER PRIMARY KEY, hash text NOT NULL, created_at numeric)`);
}

function statements(text: string): string[] {
  return text
    .split("--> statement-breakpoint")
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * 未適用のマイグレーションを順に適用する（drizzle-orm の migrator と同じ記録の仕方を、同期で行う）。
 * Durable Object の中では blockConcurrencyWhile の中で呼ぶので、同時に走らない。
 */
export function migrate(db: DB): void {
  if (appliedUntil(db) === null) {
    if (!isEmptyDb(db)) throw new Error("Souieba v3 のものではない DB です（マイグレーションの記録がありません）");
    createMigrationsTable(db);
  }
  for (const entry of journal.entries) {
    if (entry.when <= (appliedUntil(db) ?? 0)) continue;
    const text = migrations[`m${String(entry.idx).padStart(4, "0")}`];
    if (!text) throw new Error(`マイグレーション ${entry.tag} がありません`);
    db.transaction(() => {
      if (entry.when <= (appliedUntil(db) ?? 0)) return;
      for (const stmt of statements(text)) db.run(sql.raw(stmt));
      db.run(sql`INSERT INTO ${sql.identifier(MIGRATIONS_TABLE)} (hash, created_at) VALUES (${entry.tag}, ${entry.when})`);
    });
  }
}

/** まだテーブルが1つもない（新しく作った）DB か */
export function isEmptyDb(db: DB): boolean {
  return !db.get(sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' LIMIT 1`);
}

export { schema };
