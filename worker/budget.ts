import type { Db } from '../src/store.ts';

// Cloudflare's free plan, per day until 00:00 UTC. Past these the object may
// not start, and then nothing could lock a card.
// https://developers.cloudflare.com/durable-objects/platform/pricing/
const FREE = { requests: 100_000, read: 5_000_000, written: 100_000 } as const;
const STOP_AT = 0.7;
const SAVE_EVERY = 200;

type Used = Record<keyof typeof FREE, number>;

/** Counts what we use today. The count is saved now and then, so a restart doesn't forget it. */
export class Budget {
  #sql: SqlStorage;
  #day: string;
  #used: Used;
  #since = 0;
  #clock: () => number;

  constructor(sql: SqlStorage, clock: () => number = Date.now) {
    this.#sql = sql;
    this.#clock = clock;
    this.#day = this.#today();
    sql.exec('CREATE TABLE IF NOT EXISTS used (day TEXT PRIMARY KEY, counts TEXT NOT NULL) WITHOUT ROWID');
    const row = sql.exec('SELECT counts FROM used WHERE day = ?', this.#day).toArray()[0];
    this.#used = row ? (JSON.parse(String(row.counts)) as Used) : { requests: 0, read: 0, written: 0 };
  }

  #today = () => new Date(this.#clock()).toISOString().slice(0, 10);

  #count(what: keyof Used, n: number) {
    const day = this.#today();
    if (day !== this.#day) {
      this.#day = day;
      this.#used = { requests: 0, read: 0, written: 0 };
      this.#sql.exec('DELETE FROM used WHERE day < ?', day);
    }
    this.#used[what] += n;
  }

  request() {
    this.#count('requests', 1);
    if (++this.#since < SAVE_EVERY) return;
    this.#since = 0;
    this.#sql.exec('INSERT OR REPLACE INTO used VALUES (?, ?)', this.#day, JSON.stringify(this.#used));
  }

  reads(n: number) {
    this.#count('read', n);
  }

  writes(n: number) {
    this.#count('written', n);
  }

  fine() {
    this.#count('requests', 0);
    return (Object.keys(FREE) as (keyof Used)[]).every((k) => this.#used[k] < FREE[k] * STOP_AT);
  }
}

/** The object's own SQLite, counted against the budget. */
export function objectDb(storage: DurableObjectStorage, budget: Budget): Db {
  const go = (sql: string, values: (string | number | null)[]) => {
    const cursor = storage.sql.exec(sql, ...values);
    const rows = cursor.toArray();
    budget.reads(cursor.rowsRead);
    budget.writes(cursor.rowsWritten);
    return rows as Record<string, unknown>[];
  };
  return {
    exec: (sql) => void go(sql, []),
    all: (sql, ...values) => go(sql, values),
    run: (sql, ...values) => void go(sql, values),
    together: (work) => storage.transactionSync(work),
    close: () => {},
  };
}
