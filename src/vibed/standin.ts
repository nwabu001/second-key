import { randomBytes } from 'node:crypto';
import { Hono } from 'hono';

// A copy of Vibed's sandbox, written from its public API reference (version
// 2.1.0) and matched to the real one's answers on 31 December 2026. It lets the app run and be tested without
// a key. It is a stand-in: the real sandbox may differ where the reference is
// silent, so run `npm run preflight` once you have a key.

interface FakeCard {
  id: string;
  client_ref: string;
  name: string;
  balance: number;
  frozen: boolean;
  last4: string;
  created_at: string;
  transactions: { id: string; description: string; amount_usd: number; status: string; decline_reason: string | null; date: string }[];
}

interface FakePayment {
  id: string;
  status: string;
  purpose: string;
  card_id: string | null;
  amount_usd: number;
  price_usd: number;
  fee_usd: number;
  pay_amount: number;
  pay_address: string;
  name: string;
  client_ref: string;
  expires_at: string;
}

const PRICE = { card: 10.05, percent: 3.8, fixed: 0.1, min: 5 };
const round = (n: number) => Math.round(n * 100) / 100;
const id = () => randomBytes(9).toString('hex');

export interface Standin {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  cards: Map<string, FakeCard>;
  payments: Map<string, FakePayment>;
  codes: { code: string; kind: string; received_at: string }[];
  /** Tests set this to make the next calls to matching paths fail. */
  trouble: { path: RegExp; status: number; code: string; times: number; quiet?: boolean }[];
  calls: string[];
  /** How many cards fit. The real sandbox holds 50. */
  room: number;
}

export function standin(clock: () => number = Date.now): Standin {
  const cards = new Map<string, FakeCard>();
  const payments = new Map<string, FakePayment>();
  const answered = new Map<string, { status: number; body: string }>();
  const codes: Standin['codes'] = [];
  const trouble: Standin['trouble'] = [];
  const calls: string[] = [];
  const bank: Standin = { cards, payments, codes, trouble, calls, room: 50, fetch: async (url, init) => app.request(url, init) };
  const now = () => new Date(clock()).toISOString();
  const app = new Hono().basePath('/api/v1');

  app.use(async (c, next) => {
    const path = new URL(c.req.url).pathname.replace('/api/v1', '');
    calls.push(`${c.req.method} ${path}`);
    const bad = trouble.find((t) => t.times > 0 && t.path.test(`${c.req.method} ${path}`));
    if (bad) {
      bad.times--;
      // "quiet" trouble does the work but loses the answer, like a dropped line.
      if (bad.quiet) await next();
      c.res = Response.json({ error: { code: bad.code, message: 'Trouble on purpose.' } }, { status: bad.status });
      return;
    }
    if (path !== '/pricing' && !/^Bearer vbd_test_/.test(c.req.header('authorization') ?? '')) {
      return c.json({ error: { code: 'UNAUTHORIZED', message: 'Missing, wrong or revoked API key.' } }, 401);
    }
    const again = c.req.header('idempotency-key');
    if (c.req.method === 'POST' && again) {
      const before = answered.get(again);
      if (before) return c.body(before.body, before.status as 200, { 'content-type': 'application/json' });
      await next();
      if (c.res.ok) answered.set(again, { status: c.res.status, body: await c.res.clone().text() });
      return;
    }
    await next();
  });

  const missing = (code: string) => ({ error: { code, message: 'Not found on your account.' } });
  const bad = (message: string) => ({ error: { code: 'BAD_AMOUNT', message } });

  app.get('/pricing', (c) =>
    c.json({
      card_issue_usd: 20.1, topup_fee_percent: 3, topup_fixed_fee_usd: 0, topup_max_usd: null,
      online_card: { card_issue_usd: PRICE.card, topup_fee_percent: PRICE.percent, topup_fixed_fee_usd: PRICE.fixed, topup_min_usd: PRICE.min },
    }),
  );

  app.post('/payments', async (c) => {
    const body = (await c.req.json()) as Record<string, any>;
    const amount = Number(body.amount_usd);
    if (!(amount >= PRICE.min)) return c.json(bad(`Minimum ${PRICE.min} USD.`), 400);
    const purpose = body.type ?? (body.card_id ? 'topup' : 'card');
    if (purpose === 'topup' && !cards.has(body.card_id)) return c.json(missing('CARD_NOT_FOUND'), 404);
    if (purpose === 'card' && body.card_type !== 'online') {
      return c.json({ error: { code: 'PHONE_REQUIRED', message: 'New cards need the customer’s mobile number.' } }, 400);
    }
    const price = round((purpose === 'card' ? PRICE.card : 0) + amount * (1 + PRICE.percent / 100) + PRICE.fixed);
    const p: FakePayment = {
      id: `pay_test_${id()}`, status: 'waiting', purpose, card_id: body.card_id ?? null, amount_usd: amount, price_usd: price, fee_usd: 0, pay_amount: price,
      pay_address: 'SANDBOX-no-real-address', name: body.name ?? '', client_ref: body.client_ref ?? '', expires_at: new Date(clock() + 24 * 3600_000).toISOString(),
    };
    payments.set(p.id, p);
    return c.json(showPayment(p), 201);
  });

  const showPayment = (p: FakePayment) => ({
    ...p, object: 'payment', card_type: 'online', pay_currency: 'USDC', pay_network: 'solana', livemode: false,
    // No links with test money, so nobody can send real USDC to it.
    checkout_url: null, solana_pay_url: null,
  });

  app.get('/payments/:id', (c) => {
    const p = payments.get(c.req.param('id'));
    return p ? c.json(showPayment(p)) : c.json(missing('PAYMENT_NOT_FOUND'), 404);
  });

  app.post('/sandbox/payments/:id/pay', (c) => {
    const p = payments.get(c.req.param('id'));
    if (!p) return c.json(missing('PAYMENT_NOT_FOUND'), 404);
    if (p.status === 'waiting') {
      if (p.purpose === 'card') {
        if (cards.size >= bank.room) return c.json({ error: { code: 'BAD_REQUEST', message: `The sandbox holds up to ${bank.room} open cards. Close some or reset.` } }, 400);
        const card: FakeCard = {
          id: `card_test_online_${id()}`, client_ref: p.client_ref, name: p.name, balance: p.amount_usd, frozen: false,
          last4: String(1000 + (randomBytes(2).readUInt16BE() % 9000)), created_at: now(), transactions: [],
        };
        cards.set(card.id, card);
        p.card_id = card.id;
      } else {
        const card = cards.get(p.card_id!)!;
        card.balance = round(card.balance + p.amount_usd);
      }
      const card = cards.get(p.card_id!)!;
      card.transactions.unshift({ id: id(), description: 'Top-up', amount_usd: p.amount_usd, status: 'success', decline_reason: null, date: now() });
      p.status = 'completed';
    }
    return c.json(showPayment(p));
  });

  const showCard = (card: FakeCard) => ({
    id: card.id, status: card.frozen ? 'frozen' : 'active', type: 'online', wallet_method: 'none', last4: card.last4, expiry: '12/29',
    balance_usd: card.balance, frozen: card.frozen, client_ref: card.client_ref, name: card.name, created_at: card.created_at, livemode: false,
  });

  app.get('/cards/:id', (c) => {
    const card = cards.get(c.req.param('id'));
    if (!card) return c.json(missing('CARD_NOT_FOUND'), 404);
    if (c.req.query('reveal') !== 'true') return c.json(showCard(card));
    return c.json({ ...showCard(card), number: `400000000000${card.last4}`, cvv: '123' });
  });

  app.get('/cards/:id/transactions', (c) => {
    const card = cards.get(c.req.param('id'));
    return card ? c.json({ data: card.transactions }) : c.json(missing('CARD_NOT_FOUND'), 404);
  });

  app.get('/cards/:id/codes', (c) => c.json({ codes, wallet_code_status: 'none' }));

  for (const [path, frozen] of [['freeze', true], ['unfreeze', false]] as const) {
    app.post(`/cards/:id/${path}`, (c) => {
      const card = cards.get(c.req.param('id'));
      if (!card) return c.json(missing('CARD_NOT_FOUND'), 404);
      card.frozen = frozen;
      return c.json({ id: card.id, status: frozen ? 'frozen' : 'active' });
    });
  }

  app.post('/sandbox/cards/:id/transactions', async (c) => {
    const card = cards.get(c.req.param('id'));
    if (!card) return c.json(missing('CARD_NOT_FOUND'), 404);
    const body = (await c.req.json()) as Record<string, any>;
    const amount = Number(body.amount_usd);
    const approved = body.outcome !== 'declined';
    if (approved) card.balance = round(card.balance - amount);
    const t = {
      id: id(), description: String(body.merchant ?? 'SHOP').toUpperCase(), amount_usd: -amount, status: approved ? 'success' : 'declined',
      decline_reason: approved ? null : 'Declined (simulated)', date: now(),
    };
    card.transactions.unshift(t);
    return c.json(t, 201);
  });

  app.notFound((c) => c.json(missing('NOT_FOUND'), 404));

  return bank;
}
