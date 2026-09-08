import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AsyncLocalStorage } from "node:async_hooks";

function normalizeParam(value) {
  if (value === undefined) return null;
  if (typeof value === "boolean") return value ? 1 : 0;
  return value;
}

export class SqliteStatement {
  #db;
  #sql;
  #params = [];
  #execute;

  constructor(db, sql, execute = (fn) => fn()) {
    this.#db = db;
    this.#sql = sql;
    this.#execute = execute;
  }

  bind(...params) {
    this.#params = params.map(normalizeParam);
    return this;
  }

  run() {
    return this.#execute(() => {
    const stmt = this.#db.prepare(this.#sql);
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
    const stmt = this.#db.prepare(this.#sql);
    return { results: stmt.all(...this.#params), success: true };
    });
  }

  first() {
    return this.#execute(() => {
    const stmt = this.#db.prepare(this.#sql);
    return stmt.get(...this.#params) ?? null;
    });
  }

  raw() {
    return this.#execute(() => {
    const stmt = this.#db.prepare(this.#sql);
    return stmt.all(...this.#params).map((row) => Object.values(row));
    });
  }
}

export class SqliteDatabase {
  #db;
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

  prepare(sql) {
    return new SqliteStatement(this.#db, sql, (fn) => this.#execute(fn));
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
        this.#db.exec("ROLLBACK");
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
        this.#db.exec("ROLLBACK");
        for (const undo of owner.rollback) undo();
        throw error;
      } finally {
        this.#owner = null;
      }
    });
  }

  close() {
    this.#db.close();
  }
}

export function createSqliteDb(path = process.env.DATABASE_PATH || "./data/taskcheck.sqlite") {
  return new SqliteDatabase(path);
}
