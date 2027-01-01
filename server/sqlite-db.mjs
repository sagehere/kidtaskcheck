import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AsyncLocalStorage } from "node:async_hooks";

const MAX_STMT_CACHE = 200;

function normalizeParam(value) {
  if (value === undefined) return null;
  if (typeof value === "boolean") return value ? 1 : 0;
  return value;
}

export class SqliteStatement {
  #prepareStmt;
  #sql;
  #params = [];
  #execute;

  constructor(prepareStmt, sql, execute = (fn) => fn()) {
    this.#prepareStmt = prepareStmt;
    this.#sql = sql;
    this.#execute = execute;
  }

  bind(...params) {
    this.#params = params.map(normalizeParam);
    return this;
  }

  run() {
    return this.#execute(() => {
      const stmt = this.#prepareStmt(this.#sql);
      const info = stmt.run(...this.#params);
      return {
        success: true,
        meta: {
          changes: info.changes,
          last_row_id: Number(info.lastInsertRowId)
        }
      };
    });
  }

  all() {
    return this.#execute(() => {
      const stmt = this.#prepareStmt(this.#sql);
      return { results: stmt.all(...this.#params), success: true };
    });
  }

  first() {
    return this.#execute(() => {
      const stmt = this.#prepareStmt(this.#sql);
      return stmt.get(...this.#params) ?? null;
    });
  }

  raw() {
    return this.#execute(() => {
      const stmt = this.#prepareStmt(this.#sql);
      return stmt.all(...this.#params).map((row) => Object.values(row));
    });
  }
}

export class SqliteDatabase {
  #db;
  #stmtCache = new Map();
  #context = new AsyncLocalStorage();
  #owner = null;
  #tail = null;

  transactionOwner() {
    return this.#owner && this.#context.getStore() === this.#owner ? this.#owner : null;
  }

  onRollback(fn) {
    this.transactionOwner()?.rollback.push(fn);
  }

  constructor(path) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.#db = new DatabaseSync(path);
    this.#db.exec("PRAGMA foreign_keys = ON");
    this.#db.exec("PRAGMA journal_mode = WAL");
    this.#db.exec("PRAGMA busy_timeout = 5000");
  }

  #getPrepared(sql) {
    if (/^\s*(ALTER|CREATE|DROP)\b/i.test(sql)) {
      this.#stmtCache.clear();
      return this.#db.prepare(sql);
    }
    const cached = this.#stmtCache.get(sql);
    if (cached) {
      this.#stmtCache.delete(sql);
      this.#stmtCache.set(sql, cached);
      return cached;
    }
    const stmt = this.#db.prepare(sql);
    if (this.#stmtCache.size >= MAX_STMT_CACHE) {
      const oldest = this.#stmtCache.keys().next().value;
      if (oldest !== undefined) this.#stmtCache.delete(oldest);
    }
    this.#stmtCache.set(sql, stmt);
    return stmt;
  }

  prepare(sql) {
    return new SqliteStatement((query) => this.#getPrepared(query), sql, (fn) => this.#execute(fn));
  }

  #execute(fn) {
    if (this.#owner && this.#context.getStore() === this.#owner) return fn();
    if (!this.#tail) return fn();
    return this.#enqueue(fn);
  }

  #enqueue(fn) {
    const work = (this.#tail || Promise.resolve()).then(fn);
    const tail = work.catch(() => {});
    this.#tail = tail;
    tail.then(() => { if (this.#tail === tail) this.#tail = null; });
    return work;
  }

  exec(sql) {
    return this.#execute(() => {
      // DDL changes may invalidate cached statements.
      if (/\b(ALTER|CREATE|DROP)\b/i.test(sql)) this.#stmtCache.clear();
      this.#db.exec(sql);
      return { success: true };
    });
  }

  batch(statements) {
    return this.#execute(() => {
      if (this.#owner && this.#context.getStore() === this.#owner) return statements.map((statement) => statement.run());
      this.#db.exec("BEGIN IMMEDIATE");
      const owner = { rollback: [] };
      this.#owner = owner;
      try {
        const result = this.#context.run(owner, () => statements.map((statement) => statement.run()));
        this.#db.exec("COMMIT");
        return result;
      } catch (error) {
        try { this.#db.exec("ROLLBACK"); } catch {}
        for (const undo of owner.rollback) undo();
        throw error;
      } finally { this.#owner = null; }
    });
  }

  async transaction(fn) {
    if (this.#owner && this.#context.getStore() === this.#owner) return fn();
    return this.#enqueue(async () => {
      this.#db.exec("BEGIN IMMEDIATE");
      const owner = { rollback: [] };
      this.#owner = owner;
      try {
        const result = await this.#context.run(owner, fn);
        if (result instanceof Response && !result.ok) throw result;
        this.#db.exec("COMMIT");
        return result;
      } catch (error) {
        try { this.#db.exec("ROLLBACK"); } catch {}
        for (const undo of owner.rollback) undo();
        throw error;
      } finally {
        this.#owner = null;
      }
    });
  }

  close() {
    this.#stmtCache.clear();
    this.#db.close();
  }
}

export function createSqliteDb(path = process.env.DATABASE_PATH || "./data/taskcheck.sqlite") {
  return new SqliteDatabase(path);
}
