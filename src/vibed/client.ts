import { randomUUID } from 'node:crypto';
import type { Payment, Tx } from '../group.ts';
import { noteCall } from '../trace.ts';
import { LOCK, LOOK, PERSON, type Lane, type Rank } from './lane.ts';

/** A refusal or failure from Vibed, with what we need to decide whether to try again. */
export class VibedError extends Error {
  status: number;
  code: string;
  retryAfterMs: number;
  constructor(status: number, code: string, message: string, retryAfterMs = 0) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfterMs = retryAfterMs;
  }
  /** Worth trying again: nothing was decided. */
  get passing() {
    return this.status === 0 || this.status === 429 || this.status >= 500;
  }
}

export interface Prices {
  cardCents: number;
  percent: number;
  fixedCents: number;
  minCents: number;
}

export interface CardState {
  id: string;
  status: string;
  frozen: boolean | null;
  cents: number | null;
  last4: string;
}

export interface Secrets {
  number: string;
  cvv: string;
  expiry: string;
  name: string;
  billingAddress: string;
  detailsUrl: string;
}

export interface NewPayment {
  purpose: 'card' | 'topup';
  cardId?: string;
  cents: number;
  groupId: string;
  label: string;
}

type Json = Record<string, any>;
export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

const cents = (usd: unknown): number => Math.round(Number(usd) * 100);
const maybeCents = (usd: unknown): number | null => (usd === null || usd === undefined || Number.isNaN(Number(usd)) ? null : cents(usd));
const usd = (c: number) => Number((c / 100).toFixed(2));
const text = (value: unknown) => (typeof value === 'string' ? value : value === null || value === undefined ? '' : String(value));
const at = (value: unknown, fallback: number) => {
  const time = Date.parse(text(value));
  return Number.isNaN(time) ? fallback : time;
};

/**
 * Vibed's white-label Cards API, only the parts Second Key uses. It asks for
 * "online" cards: they need no phone number, so no cardholder details are
 * ever made up for the group.
 */
export class Vibed {
  #base: string;
  #key: string;
  #fetch: Fetch;
  #pauseMs: number;
  #lane: Lane | null;
  #prices: { value: Prices; at: number } | null = null;

  constructor(options: { base: string; key: string; fetch?: Fetch; pauseMs?: number; lane?: Lane | null }) {
    this.#base = options.base;
    this.#key = options.key;
    this.#pauseMs = options.pauseMs ?? 300;
    this.#lane = options.lane ?? null;
    this.#fetch = options.fetch ?? ((url, init) => fetch(url, init));
  }

  async #call(method: 'GET' | 'POST', path: string, body?: Json, idempotency = randomUUID()): Promise<Json> {
    const tries = 3;
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.#once(method, path, body, idempotency);
      } catch (error) {
        // The same Idempotency-Key goes with every try, so a retry can't pay twice.
        if (!(error instanceof VibedError) || !error.passing || attempt === tries) throw error;
        await new Promise((r) => setTimeout(r, Math.min(error.retryAfterMs || this.#pauseMs * attempt, 3000)));
      }
    }
  }

  /** One step, uninterrupted by other calls where that matters. */
  #step<T>(rank: Rank, work: () => Promise<T>): Promise<T> {
    return this.#lane ? this.#lane.run(rank, work) : work();
  }

  /**
   * Do something and return what it made. In the sandbox, also read it back and
   * do it again if it's gone. Never with real money: there, doing it again could
   * pay twice, and one answer is enough.
   */
  async #surely<T>(work: () => Promise<T>, there: (made: T) => Promise<boolean>): Promise<T> {
    for (let left = 5; ; left--) {
      const made = await work();
      if (!this.#lane || (await there(made).catch(gone))) return made;
      if (!left) throw new VibedError(503, 'NOT_KEPT', 'Vibed’s sandbox didn’t keep that.');
    }
  }

  async #once(method: 'GET' | 'POST', path: string, body: Json | undefined, idempotency: string): Promise<Json> {
    const headers: Record<string, string> = { accept: 'application/json', authorization: `Bearer ${this.#key}` };
    if (method === 'POST') {
      headers['content-type'] = 'application/json';
      headers['idempotency-key'] = idempotency;
    }
    const began = Date.now();
    let response: Response;
    try {
      response = await this.#fetch(this.#base + path, {
        method, headers, signal: AbortSignal.timeout(12_000),
        ...(method === 'POST' ? { body: JSON.stringify(body ?? {}) } : {}),
      });
    } catch {
      noteCall(`${method} ${path}`, 0, Date.now() - began);
      throw new VibedError(0, 'UNREACHABLE', "Vibed isn't answering right now.");
    }
    noteCall(`${method} ${path}`, response.status, Date.now() - began);
    const json = (await response.json().catch(() => null)) as Json | null;
    if (!response.ok) {
      const wait = Number(response.headers.get('retry-after'));
      throw new VibedError(
        response.status, text(json?.error?.code) || `HTTP_${response.status}`,
        text(json?.error?.message) || 'Vibed refused that.', wait > 0 ? wait * 1000 : 0,
      );
    }
    if (!json || typeof json !== 'object') throw new VibedError(502, 'BAD_ANSWER', 'Vibed sent an answer we couldn’t read.');
    return json;
  }

  async prices(now: number): Promise<Prices> {
    if (this.#prices && now - this.#prices.at < 10 * 60_000) return this.#prices.value;
    const online = (await this.#step(PERSON, () => this.#call('GET', '/pricing'))).online_card ?? {};
    const value: Prices = {
      cardCents: cents(online.card_issue_usd), percent: Number(online.topup_fee_percent),
      fixedCents: cents(online.topup_fixed_fee_usd ?? 0), minCents: cents(online.topup_min_usd ?? 5),
    };
    if (![value.cardCents, value.percent, value.fixedCents, value.minCents].every(Number.isFinite)) {
      throw new VibedError(502, 'BAD_ANSWER', 'Vibed’s price list has changed shape.');
    }
    this.#prices = { value, at: now };
    return value;
  }

  async pay(input: NewPayment, now: number): Promise<Omit<Payment, 'by' | 'byName'>> {
    const ask = {
      type: input.purpose, amount_usd: usd(input.cents), client_ref: input.groupId,
      ...(input.purpose === 'card' ? { card_type: 'online', name: input.label } : { card_id: input.cardId }),
    };
    const json = await this.#step(PERSON, () => this.#surely(
      () => this.#call('POST', '/payments', ask),
      async (made) => !!(await this.#call('GET', `/payments/${encodeURIComponent(text(made.id))}`)).id,
    ));
    const payCents = maybeCents(json.pay_amount);
    const address = text(json.pay_address);
    if (!json.id || payCents === null || !address) throw new VibedError(502, 'BAD_ANSWER', 'Vibed sent a payment we couldn’t read.');
    return {
      id: text(json.id), at: now, purpose: input.purpose, cents: input.cents, payCents, address,
      solanaUrl: text(json.solana_pay_url), checkoutUrl: text(json.checkout_url), expiresAt: at(json.expires_at, now + 24 * 3600_000), state: 'waiting',
    };
  }

  async payment(id: string): Promise<{ state: Payment['state']; cardId: string; error: string }> {
    const json = await this.#step(LOOK, () => this.#call('GET', `/payments/${encodeURIComponent(id)}`));
    const states: Record<string, Payment['state']> = {
      waiting: 'waiting', paid: 'paid', processing: 'paid', completed: 'done', failed: 'failed', expired: 'expired', underpaid: 'underpaid',
    };
    const state = states[text(json.status)];
    if (!state) throw new VibedError(502, 'BAD_ANSWER', 'Vibed sent a payment status we don’t know.');
    // Finished without a card id would lose the card, so wait for one.
    if (state === 'done' && !json.card_id) return { state: 'paid', cardId: '', error: '' };
    return { state, cardId: text(json.card_id), error: text(json.error?.message ?? json.error) };
  }

  card(id: string): Promise<CardState> {
    return this.#step(LOOK, () => this.#card(id));
  }

  async #card(id: string): Promise<CardState> {
    const json = await this.#call('GET', `/cards/${encodeURIComponent(id)}`);
    const status = text(json.status);
    return {
      id, status, last4: text(json.last4), cents: maybeCents(json.balance_usd),
      frozen: typeof json.frozen === 'boolean' ? json.frozen : status === 'frozen' ? true : null,
    };
  }

  async secrets(id: string): Promise<Secrets> {
    const json = await this.#step(PERSON, () => this.#call('GET', `/cards/${encodeURIComponent(id)}?reveal=true`));
    return {
      number: text(json.number), cvv: text(json.cvv), expiry: text(json.expiry), name: text(json.name),
      billingAddress: text(json.billing_address), detailsUrl: text(json.details_url),
    };
  }

  async codes(id: string): Promise<{ code: string; at: number }[]> {
    const json = await this.#step(PERSON, () => this.#call('GET', `/cards/${encodeURIComponent(id)}/codes`));
    return (json.codes ?? []).map((c: Json) => ({ code: text(c.code), at: at(c.received_at, 0) })).filter((c: { code: string }) => c.code);
  }

  async transactions(id: string, now: number): Promise<Tx[]> {
    const json = await this.#step(LOOK, () => this.#call('GET', `/cards/${encodeURIComponent(id)}/transactions`));
    return (json.data ?? []).map((t: Json): Tx => {
      const reason = text(t.decline_reason);
      return {
        id: text(t.id), where: text(t.description).slice(0, 60) || 'Unknown shop', cents: cents(t.amount_usd), reason,
        ok: !reason && !/declin|fail|revers|reject|cancel/i.test(text(t.status)), at: at(t.date, now),
      };
    });
  }

  /** Freeze or unfreeze, then read the card back. Only its own answer counts as proof. */
  setLock(id: string, on: 'frozen' | 'open'): Promise<CardState> {
    const frozen = on === 'frozen';
    return this.#step(frozen ? LOCK : PERSON, async () => {
      let card: CardState | null = null;
      await this.#surely(
        () => this.#call('POST', `/cards/${encodeURIComponent(id)}/${frozen ? 'freeze' : 'unfreeze'}`),
        async () => (card = await this.#card(id)).frozen === frozen,
      );
      return card ?? this.#card(id);
    });
  }

  // ---- sandbox only ----

  pretendToPay(paymentId: string): Promise<void> {
    const at = `/payments/${encodeURIComponent(paymentId)}`;
    return this.#step(PERSON, async () => {
      await this.#surely(
        () => this.#call('POST', `/sandbox${at}/pay`),
        async () => {
          const { status, card_id } = await this.#call('GET', at);
          return status !== 'waiting' && (!card_id || !!(await this.#card(text(card_id))).id);
        },
      );
    });
  }

  /** A pretend shop. It looks at the card's real state first, so a locked card is turned down. */
  pretendToShop(cardId: string, where: string, amount: number): Promise<{ approved: boolean }> {
    const at = `/cards/${encodeURIComponent(cardId)}/transactions`;
    return this.#step(PERSON, async () => {
      const card = await this.#card(cardId);
      const approved = card.frozen === false && (card.cents ?? 0) >= amount;
      const count = async () => ((await this.#call('GET', at)).data ?? []).length as number;
      const before = this.#lane ? await count() : 0;
      await this.#surely(
        () => this.#call('POST', `/sandbox${at}`, { amount_usd: usd(amount), merchant: where, outcome: approved ? 'approved' : 'declined' }),
        async () => (await count()) > before,
      );
      return { approved };
    });
  }

  /**
   * Spend everything left on a test card and lock it again, so another group can
   * have it. Returns what has happened on it so far.
   */
  async pretendToEmpty(cardId: string, now: number): Promise<string[]> {
    try {
      const { cents } = await this.setLock(cardId, 'open');
      if (cents) await this.pretendToShop(cardId, 'Emptied', cents);
    } finally {
      await this.setLock(cardId, 'frozen');
    }
    return (await this.transactions(cardId, now)).map((t) => t.id);
  }
}

/** Vibed's sandbox holds 50 cards for an account, and its API can't close one. */
export const isFull = (error: unknown) => error instanceof VibedError && /up to \d+ open cards/i.test(error.message);

/** Reading back something that isn't there means it's gone. Any other trouble is real. */
const gone = (error: unknown) => {
  if (error instanceof VibedError && error.status === 404) return false;
  throw error;
};
