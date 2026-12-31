import { current, needed, voters, type Group, type Request } from './group.ts';
import type { Seal } from './store.ts';
import type { Line } from '../public/shared/chain.js';

// What one person sees of a group. Card numbers are never in here: they come
// from their own route, to one person, only while the card is on for them.

export function doorView(g: Group) {
  return { id: g.id, name: g.name, keys: g.keys, openedBy: g.members[0]?.name ?? '', people: g.members.length };
}

export function groupView(g: Group, me: string, extra: { book: Line[]; seals: Seal[]; trouble: string | null; toSeal: { n: number; rpc: string } | null; now: number }) {
  const now = extra.now;
  const mine = g.members.find((m) => m.key === me);
  const show = (r: Request) => {
    const common = {
      id: r.id, kind: r.kind, by: r.byName, mine: r.by === me, at: r.at, state: r.state, result: r.result ?? null, need: needed(g, r),
      yes: r.yes.map((k) => ({ key: k, name: nameOf(g, k) })), no: r.no.map((k) => ({ key: k, name: nameOf(g, k) })),
      canAnswer: r.state === 'asking' && !!mine && voters(g, r).includes(me) && !r.yes.includes(me) && (r.kind === 'let_in' || r.by !== me),
      saidNo: r.no.includes(me),
    };
    if (r.kind !== 'buy') return { ...common, who: r.who };
    return {
      ...common, what: r.what, where: r.where, cents: r.cents, until: r.window?.until ?? null, charges: r.charges, declines: r.declines,
      closedBy: r.window?.closedBy ?? null,
    };
  };
  const on = current(g, now);
  return {
    group: { id: g.id, name: g.name, keys: g.keys, practice: g.practice },
    me: { key: me, name: mine?.name ?? '', in: !!mine },
    members: g.members.map((m) => ({ key: m.key, name: m.name, letInBy: m.letInBy, in: g.tally[m.key]?.in ?? 0, out: g.tally[m.key]?.out ?? 0 })),
    card: g.card && { last4: g.card.last4, cents: g.card.cents, lock: g.card.lock, confirmedAt: g.card.confirmedAt, onFor: on?.id ?? null },
    requests: g.requests.filter((r) => r.state !== 'done').map(show),
    recent: g.requests.filter((r) => r.state === 'done').slice(-3).reverse().map(show),
    payments: g.payments
      .filter((p) => p.state === 'waiting' || p.state === 'paid')
      .map((p) => ({ ...p, mine: p.by === me, by: p.byName, byName: undefined })),
    book: extra.book.map((l) => ({ n: l.n, at: l.at, kind: l.kind, data: JSON.parse(l.data), signed: l.sig !== null })),
    sealed: extra.seals.at(-1) ?? null,
    toSeal: extra.toSeal,
    stopped: g.stopped,
    trouble: extra.trouble,
    now,
  };
}

const nameOf = (g: Group, key: string) => g.members.find((m) => m.key === key)?.name ?? 'someone who left';
