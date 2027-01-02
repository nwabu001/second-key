import { lineText, START, type Line } from '../public/shared/chain.js';
import type { Group, Note } from './group.ts';
import { sha256 } from './keys.ts';

/** The little of SQLite the store needs, so it runs on Node's and on a Durable Object's. */
export interface Db {
  exec(sql: string): void;
  all(sql: string, ...values: (string | number | null)[]): Record<string, unknown>[];
  run(sql: string, ...values: (string | number | null)[]): void;
  /** Everything in `work` is saved, or nothing is. */
  together<T>(work: () => T): T;
  close(): void;
}

export interface Seal {
  n: number;
  hash: string;
  tx: string;
  cluster: string;
  at: number;
}

export interface Session {
  groupId: string;
  key: string;
}

/**
 * Groups, their books and who is signed in. A change to a group and the lines
 * it adds to the book are saved together or not at all.
 */
export class Store {
  #db: Db;
  #waiting = new Map<string, Set<() => void>>();

  constructor(db: Db) {
    this.#db = db;
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS groups (id TEXT PRIMARY KEY, rev INTEGER NOT NULL, doc TEXT NOT NULL, touched INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS book (group_id TEXT NOT NULL, n INTEGER NOT NULL, at INTEGER NOT NULL, kind TEXT NOT NULL,
        data TEXT NOT NULL, who TEXT, words TEXT, sig TEXT, prev TEXT NOT NULL, hash TEXT NOT NULL, PRIMARY KEY (group_id, n)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, group_id TEXT NOT NULL, key TEXT NOT NULL) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS seals (group_id TEXT NOT NULL, n INTEGER NOT NULL, hash TEXT NOT NULL, tx TEXT NOT NULL,
        cluster TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (group_id, n)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS cards (card_id TEXT PRIMARY KEY, group_id TEXT NOT NULL) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS payments (payment_id TEXT PRIMARY KEY, group_id TEXT NOT NULL) WITHOUT ROWID;
    `);
  }

  close() {
    this.#db.close();
  }

  create(group: Group, notes: Note[], now: number): void {
    this.#db.together(() => {
      this.#db.run('INSERT INTO groups (id, rev, doc, touched) VALUES (?, 1, ?, ?)', group.id, JSON.stringify(group), now);
      this.#write(group.id, notes, now);
    });
  }

  read(id: string): { group: Group; rev: number } | null {
    const row = this.#db.all('SELECT rev, doc FROM groups WHERE id = ?', id)[0] as { rev: number; doc: string } | undefined;
    return row ? { rev: row.rev, group: JSON.parse(row.doc) as Group } : null;
  }

  /** Change a group. If `change` throws, nothing is saved. */
  change(id: string, now: number, change: (g: Group) => Note[] | void): Group {
    const group = this.#db.together(() => {
      const found = this.read(id);
      if (!found) throw new Error(`no group ${id}`);
      const before = JSON.stringify(found.group);
      const notes = change(found.group) ?? [];
      const after = JSON.stringify(found.group);
      if (after === before && notes.length === 0) return found.group;
      this.#db.run('UPDATE groups SET rev = rev + 1, doc = ?, touched = ? WHERE id = ?', after, now, id);
      for (const card of [found.group.card?.id, ...found.group.strayCards]) {
        // A test card can move to another group, so the last one to have it counts.
        if (card) this.#db.run('INSERT OR REPLACE INTO cards VALUES (?, ?)', card, id);
      }
      for (const p of found.group.payments) this.#db.run('INSERT OR IGNORE INTO payments VALUES (?, ?)', p.id, id);
      this.#write(id, notes, now);
      return found.group;
    });
    this.poke(id);
    return group;
  }

  #write(id: string, notes: Note[], now: number) {
    const last = this.#db.all('SELECT n, hash FROM book WHERE group_id = ? ORDER BY n DESC LIMIT 1', id)[0] as
      | { n: number; hash: string }
      | undefined;
    let n = last?.n ?? 0;
    let prev = last?.hash ?? START;
    for (const note of notes) {
      const line = {
        n: ++n, at: now, kind: note.kind, data: JSON.stringify(note.data),
        who: note.signed?.key ?? null, words: note.signed?.words ?? null, sig: note.signed?.sig ?? null, prev,
      };
      const hash = sha256(lineText(line));
      this.#db.run('INSERT INTO book VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', id, line.n, line.at, line.kind, line.data, line.who, line.words, line.sig, line.prev, hash);
      prev = hash;
    }
  }

  book(id: string, last?: number): Line[] {
    const rows = this.#db.all(
      'SELECT n, at, kind, data, who, words, sig, prev, hash FROM book WHERE group_id = ? ORDER BY n DESC LIMIT ?', id, last ?? 100_000) as unknown as Line[];
    return rows.reverse();
  }

  // ---- waiting for news ----

  /** Resolves true when the group changes, false after `ms`. */
  news(id: string, ms: number, signal?: AbortSignal): Promise<boolean> {
    return new Promise((resolve) => {
      const waiting = this.#waiting.get(id) ?? new Set();
      this.#waiting.set(id, waiting);
      const done = (changed: boolean) => {
        clearTimeout(timer);
        waiting.delete(poke);
        if (waiting.size === 0 && this.#waiting.get(id) === waiting) this.#waiting.delete(id);
        resolve(changed);
      };
      const poke = () => done(true);
      const timer = setTimeout(() => done(false), ms);
      signal?.addEventListener('abort', () => done(false), { once: true });
      waiting.add(poke);
    });
  }

  poke(id: string) {
    for (const wake of [...(this.#waiting.get(id) ?? [])]) wake();
  }

  // ---- sessions ----

  /** Only a hash of the token is kept, so a copy of the database can't sign anyone in. */
  addSession(token: string, groupId: string, key: string) {
    this.#db.run('INSERT INTO sessions VALUES (?, ?, ?)', sha256(token), groupId, key);
  }

  session(token: string): Session | null {
    const row = this.#db.all('SELECT group_id, key FROM sessions WHERE token = ?', sha256(token))[0] as
      | { group_id: string; key: string }
      | undefined;
    return row ? { groupId: row.group_id, key: row.key } : null;
  }

  // ---- looking things up ----

  groupOfCard(cardId: string): string | null {
    const row = this.#db.all('SELECT group_id FROM cards WHERE card_id = ?', cardId)[0] as { group_id: string } | undefined;
    return row?.group_id ?? null;
  }

  groupOfPayment(paymentId: string): string | null {
    const row = this.#db.all('SELECT group_id FROM payments WHERE payment_id = ?', paymentId)[0] as { group_id: string } | undefined;
    return row?.group_id ?? null;
  }

  /** Forget everything. Only for the built-in copy, whose cards are gone after a restart. */
  empty() {
    for (const table of ['groups', 'book', 'sessions', 'seals', 'cards', 'payments']) this.#db.run(`DELETE FROM ${table}`);
  }

  all(): Group[] {
    return (this.#db.all('SELECT doc FROM groups') as { doc: string }[]).map((r) => JSON.parse(r.doc) as Group);
  }

  /** Practice groups nothing has happened in since `before`, the longest left first. */
  leftPractice(before: number): Group[] {
    return (this.#db.all('SELECT doc FROM groups WHERE touched < ? ORDER BY touched', before) as { doc: string }[])
      .map((r) => JSON.parse(r.doc) as Group)
      .filter((g) => g.practice);
  }

  ids(touchedSince = 0): string[] {
    return (this.#db.all('SELECT id FROM groups WHERE touched >= ?', touchedSince) as { id: string }[]).map((r) => r.id);
  }

  addSeal(id: string, seal: Seal) {
    this.#db.run('INSERT OR REPLACE INTO seals VALUES (?, ?, ?, ?, ?, ?)', id, seal.n, seal.hash, seal.tx, seal.cluster, seal.at);
    this.#db.run('UPDATE groups SET rev = rev + 1 WHERE id = ?', id);
    this.poke(id);
  }

  /** The line a seal belongs on: the newest time the card locked. */
  lockedLine(id: string): { n: number; hash: string } | null {
    const row = this.#db.all("SELECT n, hash FROM book WHERE group_id = ? AND kind = 'locked' ORDER BY n DESC LIMIT 1", id)[0];
    return row ? { n: Number(row.n), hash: String(row.hash) } : null;
  }

  seals(id: string): Seal[] {
    return this.#db.all('SELECT n, hash, tx, cluster, at FROM seals WHERE group_id = ? ORDER BY n', id) as unknown as Seal[];
  }

  /** Counts for the front page. Practice groups, groups of one and our own tests before the launch don't count. */
  totals(from = 0) {
    const out = { groups: 0, people: 0, keysTurned: 0, bought: 0, stopped: 0 };
    for (const row of this.#db.all('SELECT doc FROM groups') as { doc: string }[]) {
      const g = JSON.parse(row.doc) as Group;
      if (g.practice || g.members.length < 2 || g.madeAt < from) continue;
      out.groups++;
      out.people += g.members.length;
      out.keysTurned += g.turned;
      out.bought += g.bought;
      out.stopped += g.stopped;
    }
    return out;
  }
}
