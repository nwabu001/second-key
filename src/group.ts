// The rules of a group, with no network, clock or database in them.
//
// Every function takes the group, changes it and writes what happened to the
// book. When something isn't allowed it throws a Refusal and the store throws
// the half-made change away. The one rule everything else protects:
//
//   nothing that matters happens on one person's word.
//
// Buying takes the group's number of keys, and so does letting someone in,
// because otherwise one person could let in their own second phone and say
// yes to themselves.

export interface Member {
  key: string;
  name: string;
  since: number;
  letInBy: string[];
}

export interface Charge {
  id: string;
  cents: number;
  where: string;
  at: number;
}

export interface Window {
  from: number;
  until: number;
  closedAt?: number;
  closedBy?: 'charge' | 'time' | 'member' | 'removed';
}

interface Common {
  id: string;
  by: string;
  byName: string;
  at: number;
  expires: number;
  yes: string[];
  no: string[];
}

export interface Buy extends Common {
  kind: 'buy';
  what: string;
  where: string;
  cents: number;
  state: 'asking' | 'ready' | 'opening' | 'on' | 'done';
  /** When we began switching the card on for this. */
  startedAt?: number;
  window?: Window;
  charges: Charge[];
  declines: { id: string; cents: number; where: string; reason: string; at: number }[];
  result?: 'bought' | 'nothing' | 'refused' | 'withdrawn' | 'expired';
}

export interface Door extends Common {
  kind: 'let_in' | 'remove';
  who: { key: string; name: string };
  state: 'asking' | 'done';
  result?: 'let_in' | 'removed' | 'refused' | 'withdrawn' | 'expired';
}

export type Request = Buy | Door;

export interface Payment {
  id: string;
  by: string;
  byName: string;
  at: number;
  purpose: 'card' | 'topup';
  cents: number;
  payCents: number;
  address: string;
  solanaUrl: string;
  checkoutUrl: string;
  expiresAt: number;
  state: 'waiting' | 'paid' | 'done' | 'failed' | 'expired' | 'underpaid' | 'dropped';
  error?: string;
  /** Set when the card came from an old practice group: what had already happened on it. */
  seenBefore?: string[];
}

export interface Card {
  id: string;
  last4: string;
  cents: number;
  // What Vibed last confirmed, or what we're waiting for it to confirm.
  lock: 'locking' | 'locked' | 'opening' | 'on';
  confirmedAt: number;
  seen: string[];
}

export interface Group {
  id: string;
  name: string;
  keys: 2 | 3;
  practice: boolean;
  madeAt: number;
  members: Member[];
  requests: Request[];
  payments: Payment[];
  card: Card | null;
  strayCards: string[];
  stopped: number;
  turned: number;
  bought: number;
  // Per person: money put in and money spent, in cents.
  tally: Record<string, { in: number; out: number }>;
}

export interface Tx {
  id: string;
  where: string;
  cents: number;
  ok: boolean;
  reason: string;
  at: number;
}

/** What goes in the book. `signer`, `words` and `sig` are there when a person signed it. */
export interface Note {
  kind: string;
  data: Record<string, unknown>;
  signed?: { key: string; words: string; sig: string };
}

export type Signed = { key: string; words: string; sig: string };

export class Refusal extends Error {
  code: string;
  status: 400 | 403 | 404 | 409 | 429;
  constructor(message: string, code: string, status: 400 | 403 | 404 | 409 | 429 = 409) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export const LIMITS = {
  members: 20,
  openRequests: 10,
  openPayments: 5,
  name: 24,
  group: 32,
  what: 60,
  where: 60,
  buyLife: 24 * 3600_000,
  doorLife: 7 * 24 * 3600_000,
  // Shops often make a tiny charge first to test a card. It doesn't use up the yes.
  testCharge: 100,
  // A charge can show up a little after the card locks.
  lateCharge: 60_000,
  keepDone: 30,
} as const;

const sameName = (a: string, b: string) => a.toLocaleLowerCase('en') === b.toLocaleLowerCase('en');

export function member(g: Group, key: string): Member {
  const found = g.members.find((m) => m.key === key);
  if (!found) throw new Refusal("You're not in this group.", 'not_a_member', 403);
  return found;
}

export function request(g: Group, id: string): Request {
  const found = g.requests.find((r) => r.id === id);
  if (!found) throw new Refusal("That request isn't here any more.", 'no_request', 404);
  return found;
}

function buy(g: Group, id: string): Buy {
  const found = request(g, id);
  if (found.kind !== 'buy') throw new Refusal("That isn't something to buy.", 'wrong_kind', 400);
  return found;
}

/** Who may answer a request, not counting the asker's own first key. */
export function voters(g: Group, r: Request): string[] {
  const all = g.members.map((m) => m.key);
  if (r.kind === 'remove') return all.filter((k) => k !== r.who.key);
  return all;
}

/** How many yeses a request needs, the asker's own included when they're a member. */
export function needed(g: Group, r: Request): number {
  // A new group grows from one person, so until it has enough people everyone
  // already in has to agree.
  return r.kind === 'let_in' ? Math.min(g.keys, g.members.length) : g.keys;
}

export const windowOpen = (r: Request, now: number): r is Buy =>
  r.kind === 'buy' && (r.state === 'opening' || (r.state === 'on' && now < (r.window?.until ?? 0)));

/** The purchase the card is on for, or switching on for. */
export const current = (g: Group, now: number): Buy | undefined => g.requests.find((r): r is Buy => windowOpen(r, now));

// ---- people ----

export function open(input: { id: string; name: string; keys: 2 | 3; practice: boolean; opener: string; signed: Signed }, now: number): { group: Group; notes: Note[] } {
  if (!input.name) throw new Refusal('Give the group a name.', 'no_group_name', 400);
  if (!input.opener) throw new Refusal('Write your name, so the others know it is you.', 'no_name', 400);
  const group: Group = {
    id: input.id,
    name: input.name,
    keys: input.keys,
    practice: input.practice,
    madeAt: now,
    members: [{ key: input.signed.key, name: input.opener, since: now, letInBy: [] }],
    requests: [],
    payments: [],
    card: null,
    strayCards: [],
    stopped: 0,
    turned: 0,
    bought: 0,
    tally: {},
  };
  return { group, notes: [{ kind: 'opened', data: { by: input.opener, name: input.name, keys: input.keys }, signed: input.signed }] };
}

export function askToJoin(g: Group, input: { id: string; name: string; signed: Signed }, now: number): Note[] {
  const { name, signed } = input;
  if (!name) throw new Refusal('Write your name, so they know it is you.', 'no_name', 400);
  if (g.members.some((m) => m.key === signed.key)) throw new Refusal("You're already in this group.", 'already_in');
  if (g.members.length >= LIMITS.members) throw new Refusal(`A group holds up to ${LIMITS.members} people.`, 'full');
  // Two people with one name would make every "asked by" line a guess.
  const waiting = g.requests.filter((r): r is Door => r.kind === 'let_in' && r.state === 'asking');
  if (g.members.some((m) => sameName(m.name, name)) || waiting.some((r) => sameName(r.who.name, name))) {
    throw new Refusal(`There's already a ${name} here. Add a letter or a nickname.`, 'name_taken');
  }
  if (waiting.length >= LIMITS.openRequests) throw new Refusal('Too many people are waiting at the door. Ask someone inside to answer them first.', 'busy');
  addRequest(g, input.id, {
    kind: 'let_in', id: input.id, by: signed.key, byName: name, at: now, expires: now + LIMITS.doorLife,
    yes: [], no: [], who: { key: signed.key, name }, state: 'asking',
  });
  return [{ kind: 'knocked', data: { name }, signed }];
}

export function askToRemove(g: Group, input: { id: string; target: string; signed: Signed }, now: number): Note[] {
  const asker = member(g, input.signed.key);
  const target = member(g, input.target);
  if (asker.key === target.key) throw new Refusal('You can’t ask to take yourself out.', 'self');
  if (g.members.length - 1 < g.keys) {
    throw new Refusal(`That would leave fewer than ${g.keys} people, and then nobody could use the card.`, 'too_few');
  }
  if (g.requests.some((r) => r.kind === 'remove' && r.state === 'asking' && r.who.key === target.key)) {
    throw new Refusal('Someone has already asked that.', 'already_asked');
  }
  addRequest(g, input.id, {
    kind: 'remove', id: input.id, by: asker.key, byName: asker.name, at: now, expires: now + LIMITS.doorLife,
    yes: [asker.key], no: [], who: { key: target.key, name: target.name }, state: 'asking',
  });
  g.turned++;
  return [{ kind: 'asked_remove', data: { by: asker.name, name: target.name }, signed: input.signed }];
}

// ---- buying ----

export function ask(g: Group, input: { id: string; what: string; where: string; cents: number; signed: Signed }, now: number): Note[] {
  const asker = member(g, input.signed.key);
  if (!input.what) throw new Refusal('Say what you want to buy.', 'no_what', 400);
  if (!input.where) throw new Refusal('Say which shop or site.', 'no_where', 400);
  if (!Number.isSafeInteger(input.cents) || input.cents < 50) throw new Refusal('The amount should be at least $0.50.', 'bad_amount', 400);
  if (!g.card) throw new Refusal('The group has no card yet. Put money in first.', 'no_card');
  if (input.cents > g.card.cents) throw new Refusal('That’s more than the card holds. Put money in first.', 'too_much');
  if (g.members.length < g.keys) throw new Refusal(`This card needs ${g.keys} people. Invite someone first.`, 'too_few');
  addRequest(g, input.id, {
    kind: 'buy', id: input.id, by: asker.key, byName: asker.name, at: now, expires: now + LIMITS.buyLife,
    yes: [asker.key], no: [], what: input.what, where: input.where, cents: input.cents, state: 'asking', charges: [], declines: [],
  });
  g.turned++;
  return [{ kind: 'asked', data: { by: asker.name, what: input.what, where: input.where, cents: input.cents }, signed: input.signed }];
}

/** One person's yes or no. Returns the notes; the request's state says what came of it. */
export function answer(g: Group, id: string, yes: boolean, signed: Signed, now: number): Note[] {
  const who = member(g, signed.key);
  const r = request(g, id);
  if (r.state !== 'asking' || now >= r.expires) throw new Refusal('That has already been settled.', 'settled');
  if (!voters(g, r).includes(who.key)) throw new Refusal('This one is about you, so the others answer it.', 'about_you', 403);
  if (r.kind !== 'let_in' && r.by === who.key) throw new Refusal('You turned the first key. Someone else has to turn the next one.', 'own_request', 403);
  if (r.yes.includes(who.key)) throw new Refusal('You already turned your key.', 'already_answered');

  // A no can become a yes later. A yes stays, because the group may act on it at once.
  r.no = r.no.filter((k) => k !== who.key);
  (yes ? r.yes : r.no).push(who.key);
  if (yes) g.turned++;

  const about = r.kind === 'buy' ? { what: r.what, by: r.byName } : { name: r.who.name };
  const notes: Note[] = [{ kind: `${r.kind}_${yes ? 'yes' : 'no'}`, data: { voter: who.name, ...about }, signed }];
  return notes.concat(settle(g, r, now));
}

function settle(g: Group, r: Request, now: number): Note[] {
  const need = needed(g, r);
  if (r.yes.length >= need) {
    if (r.kind === 'buy') {
      r.state = 'ready';
      return [];
    }
    r.state = 'done';
    if (r.kind === 'let_in') {
      r.result = 'let_in';
      g.members.push({ key: r.who.key, name: r.who.name, since: now, letInBy: r.yes.map((k) => member(g, k).name) });
      return [{ kind: 'let_in', data: { name: r.who.name, by: g.members.at(-1)!.letInBy } }];
    }
    r.result = 'removed';
    return takeOut(g, r.who.key, now);
  }
  const open = voters(g, r).filter((k) => !r.yes.includes(k) && !r.no.includes(k)).length;
  if (r.yes.length + open < need) {
    r.state = 'done';
    r.result = 'refused';
    return [{ kind: `${r.kind}_refused`, data: r.kind === 'buy' ? { what: r.what, by: r.byName } : { name: r.who.name } }];
  }
  return [];
}

function takeOut(g: Group, key: string, now: number): Note[] {
  const gone = member(g, key);
  g.members = g.members.filter((m) => m.key !== key);
  const notes: Note[] = [{ kind: 'removed', data: { name: gone.name } }];
  for (const r of g.requests) {
    if (r.state === 'done') continue;
    if (r.by === key) {
      if (r.kind === 'buy' && (r.state === 'on' || r.state === 'opening')) {
        closeWindow(r, 'removed', now);
        if (g.card) g.card.lock = 'locking';
      }
      r.state = 'done';
      r.result = r.kind === 'buy' && r.charges.length ? 'bought' : 'withdrawn';
      continue;
    }
    // Their yes went with them.
    r.yes = r.yes.filter((k) => k !== key);
    r.no = r.no.filter((k) => k !== key);
    if (r.kind === 'buy' && r.state === 'ready' && r.yes.length < g.keys) r.state = 'asking';
  }
  return notes;
}

export function withdraw(g: Group, id: string, signed: Signed): Note[] {
  const r = request(g, id);
  if (r.by !== signed.key) throw new Refusal('Only the person who asked can take it back.', 'not_yours', 403);
  if (r.state !== 'asking' && r.state !== 'ready') throw new Refusal('That has already been settled.', 'settled');
  r.state = 'done';
  r.result = 'withdrawn';
  return [{ kind: 'withdrawn', data: r.kind === 'buy' ? { by: r.byName, what: r.what } : { by: r.byName, name: r.who.name }, signed }];
}

/** Start switching the card on. It isn't on until Vibed says so (see `opened`). */
export function start(g: Group, id: string, key: string, now: number): void {
  const r = buy(g, id);
  if (r.by !== key) throw new Refusal('Only the person who asked can use the card for this.', 'not_yours', 403);
  if (r.state !== 'ready') throw new Refusal('The card isn’t ready for that yet.', 'not_ready');
  if (!g.card) throw new Refusal('The group has no card yet.', 'no_card');
  if (current(g, now)) throw new Refusal('Someone else is using the card. You’re next.', 'in_use');
  r.state = 'opening';
  r.startedAt = now;
  g.card.lock = 'opening';
}

/** Vibed confirmed the card is on. The minutes count from here. */
export function opened(g: Group, id: string, windowMs: number, now: number): Note[] {
  const r = buy(g, id);
  if (r.state !== 'opening' || !g.card) return [];
  r.state = 'on';
  r.window = { from: now, until: now + windowMs };
  g.card.lock = 'on';
  g.card.confirmedAt = now;
  return [{ kind: 'on', data: { by: r.byName, what: r.what, minutes: Math.round(windowMs / 60_000) } }];
}

/** Vibed wouldn't switch the card on. The yes still stands, so they can try again. */
export function couldNotOpen(g: Group, id: string): void {
  const r = buy(g, id);
  if (r.state !== 'opening' || !g.card) return;
  r.state = 'ready';
  g.card.lock = 'locking';
}

export function lockNow(g: Group, id: string, signed: Signed, now: number): Note[] {
  const who = member(g, signed.key);
  const r = buy(g, id);
  if (r.state !== 'on') throw new Refusal('The card isn’t on.', 'not_on');
  closeWindow(r, 'member', now);
  finish(g, r);
  return [{ kind: 'lock_asked', data: { by: who.name }, signed }];
}

function closeWindow(r: Buy, by: NonNullable<Window['closedBy']>, now: number) {
  if (r.window && !r.window.closedAt) {
    r.window.closedAt = now;
    r.window.closedBy = by;
  }
}

function finish(g: Group, r: Buy) {
  r.state = 'done';
  r.result = r.charges.length ? 'bought' : 'nothing';
  if (g.card) g.card.lock = 'locking';
}

export function locked(g: Group, now: number): Note[] {
  if (!g.card || g.card.lock === 'locked') return [];
  const first = g.card.confirmedAt === 0;
  g.card.lock = 'locked';
  g.card.confirmedAt = now;
  return [{ kind: 'locked', data: { first } }];
}

/** Time passing: windows close and unanswered requests lapse. */
export function tick(g: Group, now: number): Note[] {
  const notes: Note[] = [];
  for (const r of g.requests) {
    if (r.state === 'done') continue;
    if (r.kind === 'buy' && r.state === 'on') {
      if (now >= r.window!.until) {
        closeWindow(r, 'time', now);
        finish(g, r);
        if (r.result === 'nothing') notes.push({ kind: 'time_up', data: { by: r.byName, what: r.what } });
      }
      continue;
    }
    if (now >= r.expires && r.state !== 'opening') {
      r.state = 'done';
      r.result = 'expired';
      notes.push({ kind: 'lapsed', data: r.kind === 'buy' ? { what: r.what, by: r.byName } : { name: r.who.name } });
    }
  }
  return notes;
}

// ---- what Vibed tells us ----

/** Add transactions we haven't seen, newest last, and decide what each one means. */
export function sawTransactions(g: Group, txs: Tx[], now: number): Note[] {
  const card = g.card;
  if (!card) return [];
  const notes: Note[] = [];
  const fresh = txs.filter((t) => t.id && !card.seen.includes(t.id)).sort((a, b) => a.at - b.at);
  for (const t of fresh) {
    card.seen.push(t.id);
    const cents = Math.abs(t.cents);
    const owner = ownerOf(g, t, now);
    if (!t.ok) {
      if (owner) {
        owner.declines.push({ id: t.id, cents, where: t.where, reason: t.reason, at: t.at });
        notes.push({ kind: 'declined', data: { where: t.where, cents, reason: t.reason, what: owner.what } });
      } else {
        g.stopped++;
        notes.push({ kind: 'stopped', data: { where: t.where, cents } });
      }
      continue;
    }
    if (t.cents > 0) {
      // Money onto the card: a refund, unless it's one of our own top-ups.
      if (!/top.?up|load|deposit|fund/i.test(t.where)) notes.push({ kind: 'refund', data: { where: t.where, cents } });
      continue;
    }
    if (!owner) {
      notes.push({ kind: 'surprise', data: { where: t.where, cents } });
      continue;
    }
    owner.charges.push({ id: t.id, cents, where: t.where, at: t.at });
    count(g, owner.by).out += cents;
    const total = owner.charges.reduce((sum, c) => sum + c.cents, 0);
    notes.push({ kind: 'spent', data: { by: owner.byName, what: owner.what, where: t.where, cents, over: Math.max(0, total - owner.cents) } });
    if (cents <= LIMITS.testCharge) continue;
    if (owner.result !== 'bought') g.bought++;
    if (owner.state === 'on') {
      closeWindow(owner, 'charge', now);
      finish(g, owner);
    }
    owner.result = 'bought';
  }
  // Vibed returns recent history, so old ids can be forgotten.
  if (card.seen.length > 500) card.seen = card.seen.slice(-300);
  return notes;
}

/** Which yes a transaction belongs to: the window it happened in. */
function ownerOf(g: Group, t: Tx, now: number): Buy | undefined {
  const buys = g.requests.filter((r): r is Buy => r.kind === 'buy' && !!r.window).reverse();
  const on = buys.find((r) => r.state === 'on');
  const early = 10_000;
  return (
    buys.find((r) => t.at >= r.window!.from - early && t.at <= (r.window!.closedAt ?? r.window!.until) + (t.ok ? LIMITS.lateCharge : 0)) ??
    // Clocks differ. Something first seen while the card is on belongs to it.
    (on && now < on.window!.until && t.at >= on.window!.from - 5 * 60_000 ? on : undefined)
  );
}

export function sawBalance(g: Group, cents: number, last4: string): void {
  if (!g.card) return;
  g.card.cents = cents;
  if (last4) g.card.last4 = last4;
}

// ---- money in ----

export function canPay(g: Group, key: string): 'card' | 'topup' {
  member(g, key);
  if (g.payments.filter((p) => p.state === 'waiting').length >= LIMITS.openPayments) {
    throw new Refusal('Several payments are already waiting. Finish or drop one first.', 'busy');
  }
  if (g.card) return 'topup';
  if (g.payments.some((p) => p.state === 'waiting' || p.state === 'paid')) {
    // Two first payments would open two cards.
    throw new Refusal('Someone has already started the first payment. It opens the card, so finish that one first.', 'opening_card');
  }
  return 'card';
}

export function addPayment(g: Group, p: Payment): void {
  canPay(g, p.by);
  g.payments.push(p);
  const old = g.payments.filter((x) => x.state !== 'waiting' && x.state !== 'paid' && x.state !== 'done');
  if (old.length > LIMITS.keepDone) g.payments.splice(g.payments.indexOf(old[0]!), 1);
}

export function dropPayment(g: Group, id: string, key: string): void {
  member(g, key);
  const p = g.payments.find((x) => x.id === id);
  if (!p || p.state !== 'waiting') throw new Refusal('That payment has already moved on.', 'settled');
  // It's only hidden. If someone pays the old link anyway, it still counts.
  p.state = 'dropped';
}

/** The same payment under a new id, because Vibed lost the first. Only with test money. */
export function replacePayment(g: Group, id: string, made: Omit<Payment, 'by' | 'byName'>): void {
  const p = g.payments.find((x) => x.id === id);
  if (p && p.state !== 'done') Object.assign(p, made);
}

/** Can this practice group's test card go to another group? Only when nothing is going on with it. */
export const canLend = (g: Group, now: number): boolean =>
  g.practice && g.card?.lock === 'locked' && !current(g, now) && !g.payments.some((p) => p.state === 'waiting' || p.state === 'paid');

/** The practice group gives its test card up. */
export function lend(g: Group): Note[] {
  g.card = null;
  return [{ kind: 'card_lent', data: {} }];
}

export function sawPayment(g: Group, id: string, seen: { state: Payment['state']; cardId: string; error: string }, now: number): Note[] {
  const p = g.payments.find((x) => x.id === id);
  if (!p || p.state === 'done' || p.state === 'failed') return [];
  if (p.state === 'dropped' && (seen.state === 'waiting' || seen.state === 'expired')) return [];
  if (p.state === seen.state) return [];
  p.state = seen.state;
  if (seen.error) p.error = seen.error;
  if (seen.state === 'underpaid' || seen.state === 'failed') {
    return [{ kind: 'money_stuck', data: { by: p.byName, cents: p.cents, why: seen.state } }];
  }
  if (seen.state !== 'done') return [];
  count(g, p.by).in += p.cents;
  const notes: Note[] = [{ kind: 'money_in', data: { by: p.byName, cents: p.cents, paid: p.payCents } }];
  if (p.purpose === 'card') {
    if (!g.card) {
      g.card = { id: seen.cardId, last4: '', cents: p.cents, lock: 'locking', confirmedAt: 0, seen: p.seenBefore ?? [] };
      notes.unshift({ kind: p.seenBefore ? 'card_reused' : 'card_made', data: { by: p.byName } });
    } else if (seen.cardId && seen.cardId !== g.card.id) {
      // An old first payment was paid after another one had opened the card.
      g.strayCards.push(seen.cardId);
      notes.push({ kind: 'second_card', data: { by: p.byName, cents: p.cents } });
    }
  } else if (g.card) g.card.cents += p.cents;
  return notes;
}

const count = (g: Group, key: string) => (g.tally[key] ??= { in: 0, out: 0 });

function addRequest(g: Group, id: string, r: Request) {
  if (!/^[1-9A-HJ-NP-Za-km-z]{8,32}$/.test(id) || g.requests.some((x) => x.id === id)) {
    throw new Refusal('Try that again.', 'bad_request_id', 400);
  }
  if (g.requests.filter((x) => x.state !== 'done').length >= LIMITS.openRequests * 2) {
    throw new Refusal('Too many requests are open. Settle some first.', 'busy');
  }
  g.requests.push(r);
  const done = g.requests.filter((x) => x.state === 'done');
  if (done.length > LIMITS.keepDone) g.requests.splice(g.requests.indexOf(done[0]!), 1);
}
