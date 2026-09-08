import { SqliteDatabase } from "../../server/sqlite-db.mjs";

export class SqliteTestDb extends SqliteDatabase {
  private prepareCount = 0;
  constructor() { super(":memory:"); }
  prepare(sql: string): any {
    this.prepareCount += 1;
    return super.prepare(sql);
  }
  queryCount() { return this.prepareCount; }
  resetQueryCount() { this.prepareCount = 0; }
  dump(table?: string): any {
    if (table) return this.prepare(`SELECT * FROM ${table}`).all().results;
    const tables = this.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().results;
    return Object.fromEntries(tables.map((t: any) => [t.name, this.dump(t.name)]));
  }
}

export function createTestEnv(extras: Record<string, any> = {}): any {
  const db = new SqliteTestDb();
  return { DB: db, ADMIN_USERNAME: "admin", ADMIN_PASSWORD: "test-admin-pw", ENVIRONMENT: "test", ...extras, _db: db };
}
