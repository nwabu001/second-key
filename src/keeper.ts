import {
  couldNotOpen, current, locked, opened, sawBalance, sawPayment, sawTransactions, tick,
  type Buy, type Group,
} from './group.ts';
import type { Sealer } from './seal.ts';
import type { Store } from './store.ts';
import { forGroup } from './trace.ts';
import { VibedError, type Vibed } from './vibed/client.ts';

const EVERY = { onCard: 2_500, afterWindow: 10_000, payment: 4_000, slowPayment: 10 * 60_000, retry: 2_000, watched: 30_000 };
/**
 * For Vibed's sandbox. Nothing there happens except through this site, which
 * looks straight after, so there's little to look for in between, and every
 * call saved is one that can't get in another's way. Locks are as prompt as ever.
 */
export const CALM = { ...EVERY, onCard: 60_000, afterWindow: 60_000, payment: 5 * 60_000, watched: 5 * 60_000 };
const AFTER_WINDOW = 2 * 60_000;
// How soon to check again if a round of calls never comes back, and how many
// groups one waking starts on: hosts cap the calls each waking may make.
const GUARD = 10_000;
const AT_ONCE = 6;
// A switch-on that was cut off and is older than this may have worked long ago.
const STALE = 20_000;
// A round of calls that takes longer than this has hung. Let the next one start.
const HUNG = 45_000;

/**
 * Keeps each card in the state its group agreed on.
 *
 * The group's rules say what should be true ("on for Ada until 14:10"). The
 * keeper makes it true at Vibed and keeps trying until Vibed confirms, so the
 * page never says "locked" because we asked, only because the card is. All the
 * calls for one group run one after another, so an unfreeze can't overtake a
 * freeze.
 */
export class Keeper {
  #store: Store;
  #vibed: Vibed;
  #windowMs: number;
  #clock: () => number;
  #sealer: Sealer | null;
  #queues = new Map<string, Promise<void>>();
  #due = new Map<string, number>();
  #look = new Set<string>();
  #lookedAt = new Map<string, number>();
  #timer: ReturnType<typeof setInterval> | null = null;
  #wake: ((at: number) => void) | null;
  #every: typeof EVERY;
  /** Groups whose last calls to Vibed failed: Vibed's reason, and how many times in a row. */
  trouble = new Map<string, { code: string; times: number }>();

  constructor(options: { store: Store; vibed: Vibed; windowMs: number; clock?: () => number; sealer?: Sealer | null; wake?: (at: number) => void; every?: typeof EVERY }) {
    this.#store = options.store;
    this.#vibed = options.vibed;
    this.#windowMs = options.windowMs;
    this.#clock = options.clock ?? Date.now;
    this.#sealer = options.sealer ?? null;
    this.#wake = options.wake ?? null;
    this.#every = options.every ?? EVERY;
  }

  /** Pick up where the last run stopped: a card left on must still lock on time. */
  start() {
    this.resume();
    this.#timer = setInterval(() => this.sweep(), 500);
    this.#timer.unref();
  }

  /** The same for a host that wakes us itself: call `sweep` after this and at the times passed to `wake`. */
  resume() {
    for (const g of this.#store.all()) if (unfinished(g, this.#clock())) this.#due.set(g.id, 0);
  }

  /**
   * Compare what's saved with what we mean to do, and put right anything that
   * was forgotten or is late. True while there's something to come back for.
   */
  audit(): boolean {
    const now = this.#clock();
    let left = false;
    for (const g of this.#store.all()) {
      if (!unfinished(g, now)) continue;
      left = true;
      const on = current(g, now);
      const late = !!on?.window && on.window.until <= now;
      if (!this.#queues.has(g.id) && (late || !this.#due.has(g.id))) this.#due.set(g.id, 0);
    }
    return left;
  }

  /** Resolves when everything under way is done. */
  async idle() {
    await Promise.allSettled(this.#queues.values());
  }

  async stop() {
    if (this.#timer) clearInterval(this.#timer);
    await this.idle();
  }

  /** Start on every group that's due, cards that may be on first. */
  sweep() {
    const now = this.#clock();
    const open = (id: string) => {
      const card = this.#store.read(id)?.group.card;
      return card && card.lock !== 'locked' ? 0 : 1;
    };
    const ids = [...this.#due].filter(([id, when]) => when <= now && !this.#queues.has(id)).map(([id]) => ({ id, rank: open(id) }));
    ids.sort((a, b) => a.rank - b.rank);
    for (const { id } of ids.slice(0, AT_ONCE)) {
      this.#due.delete(id);
      void this.tend(id);
    }
    this.#arm();
  }

  /**
   * Ask the host to wake us for the next thing due. While calls are under way
   * it's a guard: if we're stopped halfway, the wake-up is already booked, and
   * it's booked before the call that switches a card on goes out.
   */
  #arm() {
    if (!this.#wake) return;
    let next = this.#queues.size ? this.#clock() + GUARD : Infinity;
    for (const [id, when] of this.#due) if (!this.#queues.has(id)) next = Math.min(next, when);
    if (Number.isFinite(next)) this.#wake(next);
  }

  /** Someone has the group open. Refresh the balance and check the lock, but not on every poll. */
  watched(id: string) {
    const now = this.#clock();
    if (now - (this.#lookedAt.get(id) ?? 0) < this.#every.watched || this.#queues.has(id) || this.trouble.has(id)) return;
    void this.tend(id, true);
  }

  /** Do everything the group needs right now. `look` also re-reads the card's activity. */
  tend(id: string, look = false): Promise<void> {
    if (look) this.#look.add(id);
    const before = this.#queues.get(id) ?? Promise.resolve();
    const mine = before.then(() => inTime(forGroup(id, () => this.#tend(id)))).catch((error: unknown) => {
      console.error('keeper', id, error instanceof Error ? error.message : error);
      this.#soon(id, this.#every.retry);
    });
    this.#queues.set(id, mine);
    void mine.then(() => {
      if (this.#queues.get(id) === mine) this.#queues.delete(id);
      this.#arm();
    });
    this.#arm();
    return mine;
  }

  #soon(id: string, ms: number) {
    const when = this.#clock() + ms;
    this.#due.set(id, Math.min(when, this.#due.get(id) ?? Infinity));
  }

  async #tend(id: string): Promise<void> {
    if (!this.#store.read(id)) return;
    let failed: VibedError | null = null;
    // One step failing (say, a payment check) must never keep the lock from being tried.
    const attempt = async (step: () => Promise<void>) => {
      try {
        await step();
      } catch (error) {
        if (!(error instanceof VibedError)) throw error;
        failed = error;
      }
    };

    this.#change(id, tick);
    await attempt(() => this.#turn(id));
    await attempt(() => this.#payments(id));
    if (this.#wantsLook(id)) {
      await attempt(() => this.#activity(id));
    }
    // Activity can end a window, and a first payment makes a card that has to be locked.
    await attempt(() => this.#turn(id));

    const before = this.trouble.get(id);
    const error = failed as VibedError | null;
    if (error) {
      const times = (before?.times ?? 0) + 1;
      this.trouble.set(id, { code: error.code, times });
      // Back off while Vibed is down, but never for long while a card may be on.
      const open = this.#group(id).card?.lock !== 'locked' && this.#group(id).card !== null;
      this.#soon(id, Math.min(this.#every.retry * 2 ** Math.min(times - 1, 8), open ? 10_000 : 5 * 60_000));
    } else this.trouble.delete(id);
    if (before?.code !== error?.code) this.#store.poke(id);
    if (!error) return this.#plan(id);
    // Whatever else is broken, the end of a window is always worth a try.
    const on = current(this.#group(id), this.#clock());
    if (on?.window) this.#soon(id, Math.max(0, on.window.until - this.#clock()));
  }

  #group(id: string): Group {
    return this.#store.read(id)!.group;
  }

  #change(id: string, change: (g: Group, now: number) => ReturnType<typeof tick> | void): Group {
    const now = this.#clock();
    return this.#store.change(id, now, (g) => change(g, now));
  }

  /** Make the card's real lock match what the group agreed. */
  async #turn(id: string): Promise<void> {
    const g = this.#group(id);
    if (!g.card) return;
    if (g.card.lock === 'opening') {
      const wanted = g.requests.find((r): r is Buy => r.kind === 'buy' && r.state === 'opening');
      let on = false;
      if (wanted && this.#clock() - (wanted.startedAt ?? 0) > STALE) {
        // We were stopped halfway, so the card may have been on all this time. Lock it. The yes still stands.
        this.#change(id, (x) => couldNotOpen(x, wanted.id));
      } else if (wanted) {
        try {
          on = (await this.#vibed.setLock(g.card.id, 'open')).frozen === false;
        } catch (error) {
          if (!(error instanceof VibedError)) throw error;
        }
        this.#change(id, (x, now) => (on ? opened(x, wanted.id, this.#windowMs, now) : couldNotOpen(x, wanted.id)));
      } else this.#change(id, (x) => void (x.card!.lock = 'locking'));
      if (on) {
        this.#look.add(id);
        // The group may have changed its mind while Vibed was answering.
        if (this.#group(id).card!.lock !== 'locking') return;
      }
    }
    const after = this.#group(id);
    if (after.card!.lock !== 'locking') return;
    const card = await this.#vibed.setLock(after.card!.id, 'frozen');
    if (card.frozen !== true) return this.#soon(id, this.#every.retry);
    this.#change(id, (x, now) => {
      if (card.cents !== null) sawBalance(x, card.cents, card.last4);
      return locked(x, now);
    });
    this.#sealer?.want(id);
  }

  async #payments(id: string): Promise<void> {
    const open = this.#group(id).payments.filter((p) => ['waiting', 'paid'].includes(p.state) || (p.state === 'dropped' && p.expiresAt > this.#clock()));
    for (const p of open) {
      const seen = await this.#vibed.payment(p.id).catch((error: unknown) => {
        // Vibed's sandbox can lose a payment. Asking again won't bring it back, so say so and let them start over.
        if (!(error instanceof VibedError) || error.code !== 'PAYMENT_NOT_FOUND') throw error;
        if (this.#clock() - p.at < 60_000) return null;
        return { state: 'failed' as const, cardId: '', error: 'Vibed has no record of it.' };
      });
      if (!seen) continue;
      const after = this.#change(id, (g, now) => sawPayment(g, p.id, seen, now));
      const stray = after.strayCards.at(-1);
      if (stray && stray === seen.cardId) await this.#vibed.setLock(stray, 'frozen');
      if (seen.state === 'done') this.#look.add(id);
    }
  }

  #wantsLook(id: string): boolean {
    const g = this.#group(id);
    if (!g.card) return false;
    const now = this.#clock();
    return this.#look.has(id) || !!current(g, now) || (lastWindow(g) > now - AFTER_WINDOW && now - (this.#lookedAt.get(id) ?? 0) >= this.#every.afterWindow);
  }

  async #activity(id: string): Promise<void> {
    const card = this.#group(id).card!;
    const [txs, state] = await Promise.all([this.#vibed.transactions(card.id, this.#clock()), this.#vibed.card(card.id)]);
    this.#look.delete(id);
    this.#lookedAt.set(id, this.#clock());
    this.#change(id, (g, now) => {
      const notes = sawTransactions(g, txs, now);
      if (state.cents !== null) sawBalance(g, state.cents, state.last4);
      if (g.card!.lock === 'locked' && state.frozen === false) {
        // Something outside this app switched it on. Lock it again and say so.
        g.card!.lock = 'locking';
        notes.push({ kind: 'found_open', data: {} });
      }
      return notes;
    });
  }

  /** When to look at this group again without being asked. */
  #plan(id: string) {
    const g = this.#group(id);
    const now = this.#clock();
    const on = current(g, now);
    if (on) this.#soon(id, Math.min(this.#every.onCard, Math.max(0, (on.window?.until ?? now) - now)));
    if (g.card && lastWindow(g) > now - AFTER_WINDOW) this.#soon(id, this.#every.afterWindow);
    for (const p of g.payments) {
      if (p.state !== 'waiting' && p.state !== 'paid') continue;
      this.#soon(id, now - p.at < 30 * 60_000 ? this.#every.payment : this.#every.slowPayment);
    }
    const lapse = Math.min(...g.requests.filter((r) => r.state === 'asking' || r.state === 'ready').map((r) => r.expires));
    if (Number.isFinite(lapse)) this.#soon(id, Math.max(0, lapse - now));
  }
}

/** Gives up waiting for work that has hung, so what's behind it isn't stuck for good. */
const inTime = (work: Promise<void>): Promise<void> => {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, no) => {
    timer = setTimeout(() => no(new Error('a round of calls hung')), HUNG);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
};

/** Something here still needs doing without anyone asking. */
const unfinished = (g: Group, now: number) =>
  (g.card !== null && g.card.lock !== 'locked') ||
  g.requests.some((r) => r.state !== 'done') ||
  g.payments.some((p) => p.state === 'waiting' || p.state === 'paid') ||
  lastWindow(g) > now - AFTER_WINDOW;

const lastWindow = (g: Group) =>
  Math.max(0, ...g.requests.map((r) => (r.kind === 'buy' ? (r.window?.closedAt ?? 0) : 0)));
