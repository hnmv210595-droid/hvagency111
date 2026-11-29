/**
 * Minimal Cloudflare D1 adapter over better-sqlite3, for integration tests.
 * Implements the subset of the D1 API used by the Worker (prepare/bind/first/all/run/batch/exec).
 */
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

type Value = string | number | bigint | Buffer | null;

function norm(v: unknown): Value {
  if (v === undefined || v === null) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'number' || typeof v === 'string' || typeof v === 'bigint') return v;
  if (Buffer.isBuffer(v)) return v;
  return String(v);
}

class Stmt {
  constructor(
    private db: Database.Database,
    private sql: string,
    private params: Value[] = [],
  ) {}

  bind(...args: unknown[]) {
    return new Stmt(this.db, this.sql, args.map(norm));
  }

  private prepared() {
    return this.db.prepare(this.sql);
  }

  async first<T = Record<string, unknown>>(col?: string): Promise<T | null> {
    const st = this.prepared();
    const row = (st.reader ? st.get(...this.params) : (st.run(...this.params), undefined)) as
      | Record<string, unknown>
      | undefined;
    if (!row) return null;
    return (col ? row[col] : row) as T;
  }

  async all<T = Record<string, unknown>>() {
    return this.exec<T>();
  }

  async run() {
    return this.exec();
  }

  async raw() {
    const st = this.prepared();
    return st.raw().all(...this.params);
  }

  exec<T = Record<string, unknown>>() {
    const st = this.prepared();
    if (st.reader) {
      const results = st.all(...this.params) as T[];
      return { success: true, results, meta: { changes: 0, last_row_id: 0, duration: 0 } };
    }
    const info = st.run(...this.params);
    return {
      success: true,
      results: [] as T[],
      meta: { changes: info.changes, last_row_id: Number(info.lastInsertRowid), duration: 0 },
    };
  }
}

export class D1Shim {
  db: Database.Database;

  constructor() {
    this.db = new Database(':memory:');
    this.db.pragma('foreign_keys = ON');
  }

  prepare(sql: string) {
    return new Stmt(this.db, sql);
  }

  async batch(stmts: Stmt[]) {
    const tx = this.db.transaction(() => stmts.map((s) => s.exec()));
    return tx();
  }

  async exec(sql: string) {
    this.db.exec(sql);
    return { count: 0, duration: 0 };
  }

  applyMigrations(dir = path.resolve(import.meta.dirname, '../../migrations')) {
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) {
      this.db.exec(fs.readFileSync(path.join(dir, f), 'utf8'));
    }
  }
}
