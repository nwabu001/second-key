// The whole app on Cloudflare: one Durable Object, so there is one copy of the
// truth and calls for a group still run in order. Pages stands in front of it
// and serves the files (worker/site.js).
//
// Three things make the lock happen on time with nobody's page open:
//   1. an alarm, saved with the change that opens the window, that survives
//      restarts and is booked before the card is switched on
//   2. a second object with its own alarm, that has this one sweep again every
//      minute while anything is unfinished, in case an alarm went missing
//   3. no card is switched on when the free plan's daily limits are close,
//      because past them nothing here could run to lock it
import { DurableObject } from 'cloudflare:workers';
import group from '../views/group.html';
import home from '../views/home.html';
import lost from '../views/lost.html';
import practice from '../views/try.html';
import { makeApp } from '../src/app.ts';
import { readConfig } from '../src/config.ts';
import { CALM, Keeper } from '../src/keeper.ts';
import { readSealKey, rpcTo, Sealer } from '../src/seal.ts';
import { Store } from '../src/store.ts';
import { Vibed } from '../src/vibed/client.ts';
import { Lane } from '../src/vibed/lane.ts';
import { standin } from '../src/vibed/standin.ts';
import { Budget, objectDb } from './budget.ts';

interface Env extends Record<string, unknown> {
  KEEPER: DurableObjectNamespace<SecondKey>;
  WATCHDOG: DurableObjectNamespace<Watchdog>;
}

export class SecondKey extends DurableObject<Env> {
  #keeper: Keeper;
  #sealer: Sealer | null;
  #budget: Budget;
  #fetch: (request: Request) => Response | Promise<Response>;
  #booked = Infinity;
  #watched = 0;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const settings = Object.fromEntries(Object.entries(env).filter((e): e is [string, string] => typeof e[1] === 'string'));
    const config = readConfig(settings);
    this.#budget = new Budget(ctx.storage.sql);
    const store = new Store(objectDb(ctx.storage, this.#budget));
    if (config.mode === 'copy') store.empty();
    const vibed =
      config.mode === 'copy'
        ? new Vibed({ base: 'http://standin/api/v1', key: 'vbd_test_standin', fetch: standin().fetch })
        : new Vibed({ base: config.vibedBase, key: config.vibedKey, lane: config.mode === 'sandbox' ? new Lane() : null });
    const sealer = config.seal && !config.seal.byVisitor
      ? new Sealer({ store, key: readSealKey(config.seal.secret), rpc: rpcTo(config.seal.rpc), cluster: config.seal.cluster })
      : null;
    this.#sealer = sealer;
    this.#keeper = new Keeper({ store, vibed, windowMs: config.windowMs, sealer, wake: (at) => this.#book(at), ...(config.mode === 'sandbox' ? { every: CALM } : {}) });
    this.#fetch = makeApp({
      config, store, vibed, keeper: this.#keeper, views: { home, group, practice, lost },
      ipHeader: 'x-visitor', mayOpen: () => this.#budget.fine(),
    }).fetch;
    this.#keeper.resume();
    ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS wakes (at INTEGER NOT NULL, what TEXT NOT NULL)');
    this.#note('started');
  }

  /** A short diary of when and why we woke, to prove locks don't depend on visitors. See /healthz?wakes */
  #note(what: string) {
    const now = Date.now();
    this.#budget.writes(2);
    this.ctx.storage.sql.exec('INSERT INTO wakes VALUES (?, ?)', now, what.slice(0, 200));
    this.ctx.storage.sql.exec('DELETE FROM wakes WHERE at < ?', now - 20 * 60_000);
  }

  /** One alarm at a time: keep the earliest. Storage writes go out before any call to Vibed does. */
  #book(at: number) {
    const when = Math.max(at, Date.now() + 200);
    // An alarm that should have come by now is not coming, so it doesn't count.
    if (when >= this.#booked - 50 && this.#booked > Date.now() - 2000) return;
    this.#booked = when;
    this.#budget.writes(1);
    this.ctx.waitUntil(this.ctx.storage.setAlarm(when).catch((error: unknown) => {
      this.#booked = Infinity;
      this.#note(`booking failed: ${error}`);
    }));
    if (Date.now() - this.#watched < 30_000) return;
    this.#watched = Date.now();
    this.ctx.waitUntil(this.env.WATCHDOG.get(this.env.WATCHDOG.idFromName('main')).watch().catch((error: unknown) => {
      this.#watched = 0;
      console.error('watchdog', error);
    }));
  }

  override async alarm() {
    this.#note('alarm');
    this.#booked = Infinity;
    this.#budget.request();
    this.#keeper.sweep();
    await this.#settle();
  }

  /** The watchdog's round: go by what's saved, not by what we remember. True while there's something to come back for. */
  async check(): Promise<boolean> {
    this.#note('watchdog');
    this.#booked = Infinity;
    this.#budget.request();
    const left = this.#keeper.audit();
    this.#keeper.sweep();
    await this.#settle();
    return left;
  }

  /** Stay awake while calls are out, but not so long that the next alarm is held up. */
  #settle() {
    return Promise.race([this.#keeper.idle().then(() => this.#sealer?.idle()), new Promise((r) => setTimeout(r, 8000))]);
  }

  override async fetch(request: Request) {
    this.#budget.request();
    const url = new URL(request.url);
    if (url.pathname === '/healthz' && url.searchParams.has('wakes')) {
      const alarm = await this.ctx.storage.getAlarm();
      return Response.json({ now: Date.now(), alarm, wakes: this.ctx.storage.sql.exec('SELECT at, what FROM wakes ORDER BY at').toArray() });
    }
    this.#keeper.sweep();
    return this.#fetch(request);
  }
}

const theOne = (env: Env) => env.KEEPER.get(env.KEEPER.idFromName('main'), { locationHint: 'weur' });

/** Books its own next round first, so one bad round can't be the last. */
export class Watchdog extends DurableObject<Env> {
  async watch() {
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + 60_000);
  }

  override async alarm() {
    await this.ctx.storage.setAlarm(Date.now() + 60_000);
    try {
      if (!(await theOne(this.env).check())) await this.ctx.storage.deleteAlarm();
    } catch (error) {
      console.error('watchdog', error);
    }
  }
}

export default {
  // This Worker has no public address. Only the Pages site reaches the object.
  fetch: () => new Response('Not here.', { status: 404 }),
} satisfies ExportedHandler<Env>;
