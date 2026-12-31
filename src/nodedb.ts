import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Db } from './store.ts';

/** Node's SQLite, in a folder, or in memory when there's none. */
export function nodeDb(dir: string | null): Db {
  if (dir) mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(dir ? join(dir, 'second-key.db') : ':memory:');
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;');
  return {
    exec: (sql) => db.exec(sql),
    all: (sql, ...values) => db.prepare(sql).all(...values) as Record<string, unknown>[],
    run: (sql, ...values) => void db.prepare(sql).run(...values),
    together: (work) => {
      db.exec('BEGIN IMMEDIATE');
      try {
        const out = work();
        db.exec('COMMIT');
        return out;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    close: () => db.close(),
  };
}
