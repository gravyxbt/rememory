import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ensurePrivateFile, getMigrationsDir } from '../paths.js';

const MAX_BUSY_RETRIES = 8;
const BASE_RETRY_MS = 25;

function sleepSync(ms: number): void {
  const sab = new SharedArrayBuffer(4);
  const ia = new Int32Array(sab);
  Atomics.wait(ia, 0, 0, ms);
}

function isBusyError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: string; errcode?: number; message?: string };
  return (
    e.errcode === 5 ||
    e.errcode === 6 ||
    e.code === 'ERR_SQLITE_ERROR' &&
      typeof e.message === 'string' &&
      /database is locked|database table is locked|SQLITE_BUSY/i.test(e.message)
  );
}

export function openSqliteDatabase(
  dbPath: string,
  migrationKind: 'registry' | 'project',
): DatabaseSync {
  const db = new DatabaseSync(dbPath, { timeout: 5000 });
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec('PRAGMA temp_store = MEMORY;');

  applyMigrations(db, getMigrationsDir(migrationKind));
  ensurePrivateFile(dbPath);
  return db;
}

export function applyMigrations(db: DatabaseSync, migrationsDir: string): void {
  if (!fs.existsSync(migrationsDir)) {
    throw new Error(`Migrations directory not found: ${migrationsDir}`);
  }
  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => /^\d+_.+\.sql$/.test(f))
    .sort();

  runInTransaction(db, () => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at TEXT NOT NULL
      );
    `);

    const appliedRows = db
      .prepare('SELECT version FROM schema_migrations')
      .all() as Array<{ version: number }>;
    const applied = new Set(appliedRows.map((r) => Number(r.version)));

    for (const file of files) {
      const version = Number.parseInt(file.split('_')[0]!, 10);
      if (applied.has(version)) continue;
      const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
      db.exec(sql);
      db.prepare(
        'INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)',
      ).run(version, file, new Date().toISOString());
    }
  });
}

export function runInTransaction<T>(db: DatabaseSync, fn: () => T): T {
  let attempt = 0;
  while (true) {
    try {
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = fn();
        db.exec('COMMIT');
        return result;
      } catch (innerErr) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // Ignore rollback error if transaction already closed
        }
        throw innerErr;
      }
    } catch (err) {
      if (isBusyError(err) && attempt < MAX_BUSY_RETRIES) {
        attempt += 1;
        const jitter = Math.floor(Math.random() * 15);
        sleepSync(BASE_RETRY_MS * Math.pow(1.6, attempt) + jitter);
        continue;
      }
      throw err;
    }
  }
}

export function runWithBusyRetry<T>(fn: () => T): T {
  let attempt = 0;
  while (true) {
    try {
      return fn();
    } catch (err) {
      if (isBusyError(err) && attempt < MAX_BUSY_RETRIES) {
        attempt += 1;
        const jitter = Math.floor(Math.random() * 15);
        sleepSync(BASE_RETRY_MS * Math.pow(1.6, attempt) + jitter);
        continue;
      }
      throw err;
    }
  }
}
