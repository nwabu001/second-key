import { createHmac, randomBytes } from 'node:crypto';
import { Hono, type Context, type MiddlewareHandler } from 'hono';
import qrcode from 'qrcode-generator';
import { clean, words } from '../public/shared/words.js';
import type { Config } from './config.ts';
import {
  addPayment, answer, ask, askToJoin, askToRemove, canLend, canPay, current, dropPayment, LIMITS, lend, lockNow, member, open, Refusal, replacePayment, request, start, withdraw,
  type Group, type Note, type Signed,
} from './group.ts';
import type { Keeper } from './keeper.ts';
import { isKey, sameSecret, signedBy } from './keys.ts';
import { Limit } from './limits.ts';
import { readSealKey, signSeal } from './seal.ts';
import type { Store } from './store.ts';
import { callsOf, forGroup } from './trace.ts';
import { isFull, VibedError, type NewPayment, type Vibed } from './vibed/client.ts';
import { doorView, groupView } from './view.ts';

export interface Parts {
  config: Config;
  store: Store;
  vibed: Vibed;
  keeper: Keeper;
  clock?: () => number;
  /** How long a poll waits for news. Tests make it short. */
  holdMs?: number;
  views: Record<'home' | 'group' | 'practice' | 'lost', string>;
  /** Serves public/. Left out where something in front of the app does it. */
  files?: MiddlewareHandler;
  /** The visitor's address, from a header only the proxy in front can set. */
  ipHeader?: string;
  /** False when the host may not last until the lock. Then no card is switched on. */
  mayOpen?: () => boolean;
}

type Body = Record<string, unknown>;

const HOUR = 3600_000;
// Someone whose page asked for news this recently is looking at it.
const HERE = 40_000;
// A practice group nothing has happened in for this long can lose its test card to another group.
const LEFT_ALONE = 15 * 60_000;

export function makeApp({ config, store, vibed, keeper, clock = Date.now, holdMs = 20_000, views, files, ipHeader, mayOpen = () => true }: Parts) {
  const app = new Hono();
  const here = new Map<string, number>();
  const paying = new Set<string>();
  const lending = new Set<string>();
  const limits = {
    acts: new Limit(240, 60_000),
    groups: new Limit(12, HOUR),
    practice: new Limit(20, HOUR),
    joins: new Limit(30, HOUR),
    payments: new Limit(40, 24 * HOUR),
    shops: new Limit(60, HOUR),
    seals: new Limit(60, HOUR),
  };

  // ---- small helpers ----

  const ip = (c: Context) =>
    (ipHeader && c.req.header(ipHeader)) || (c.env as { incoming?: { socket?: { remoteAddress?: string } } })?.incoming?.socket?.remoteAddress || 'local';

  const hurry = (ok: boolean) => {
    if (!ok) throw new Refusal('That’s a lot in a short time. Wait a bit and try again.', 'slow_down', 429);
  };

  const body = async (c: Context): Promise<Body> => {
    const json = await c.req.json().catch(() => null);
    if (!json || typeof json !== 'object' || Array.isArray(json)) throw new Refusal('That didn’t arrive in one piece. Try again.', 'bad_json', 400);
    return json as Body;
  };

  const find = (c: Context): { id: string; g: Group; rev: number } => {
    const id = c.req.param('id') ?? '';
    const found = store.read(id);
    if (!found) throw new Refusal('There’s no group at this address.', 'no_group', 404);
    return { id, g: found.group, rev: found.rev };
  };

  /** Who is asking, from their session. It proves who can look. Anything that counts is signed as well. */
  const whoIs = (c: Context, id: string): string | null => {
    const token = c.req.header('authorization')?.replace(/^Bearer /, '');
    const session = token ? store.session(token) : null;
    return session?.groupId === id ? session.key : null;
  };

  const insider = (c: Context) => {
    const found = find(c);
    const key = whoIs(c, found.id);
    if (!key) throw new Refusal('This phone doesn’t have a key to this group.', 'no_key', 403);
    return { ...found, key, me: member(found.g, key) };
  };

  const signed = (key: string, said: string, sig: unknown): Signed => {
    if (!signedBy(key, said, sig)) throw new Refusal('Your key didn’t fit those words. Reload the page and try again.', 'bad_signature', 403);
    return { key, words: said, sig: sig as string };
  };

  const change = (id: string, work: (g: Group) => Note[] | void) => store.change(id, clock(), work);

  const newSession = (id: string, key: string) => {
    const token = randomBytes(24).toString('base64url');
    store.addSession(token, id, key);
    return token;
  };

  const isId = (value: unknown): value is string => typeof value === 'string' && /^[1-9A-HJ-NP-Za-km-z]{16,32}$/.test(value);
  const text = (value: unknown, max: number) => clean(value, max);
  const testOnly = () => {
    if (config.mode === 'live') throw new Refusal('That only works with test money.', 'test_only', 403);
  };

  app.onError((error, c) => {
    if (error instanceof Refusal) return c.json({ error: { code: error.code, message: error.message } }, error.status);
    if (error instanceof VibedError) {
      console.error('vibed', error.status, error.code, error.message);
      const message = error.passing ? 'Vibed isn’t answering right now. Nothing was charged. Try again in a minute.' : `Vibed said no: ${clean(error.message, 160)}`;
      return c.json({ error: { code: 'vibed', message } }, 502);
    }
    console.error(error);
    return c.json({ error: { code: 'broken', message: 'Something broke on our side. Try again.' } }, 500);
  });

  // With SEAL_BY=visitor we only sign seals, and a member's browser delivers them.
  const sealKey = config.seal?.byVisitor ? readSealKey(config.seal.secret) : null;
  const unsealed = (id: string) => {
    const line = sealKey && store.lockedLine(id);
    return line && line.n > (store.seals(id).at(-1)?.n ?? 0) ? line : null;
  };

  const connect = config.seal ? ` ${new URL(config.seal.rpc).origin}` : '';
  app.use(async (c, next) => {
    await next();
    c.header('content-security-policy', `default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'${connect}; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`);
    c.header('x-content-type-options', 'nosniff');
    c.header('referrer-policy', 'no-referrer');
    c.header('permissions-policy', 'camera=(), microphone=(), geolocation=()');
    if (config.publicUrl.startsWith('https://')) c.header('strict-transport-security', 'max-age=31536000');
    if (c.req.path.startsWith('/api/')) c.header('cache-control', 'no-store');
  });

  app.use('/api/*', async (c, next) => {
    if (c.req.method === 'POST') {
      hurry(limits.acts.allow(ip(c), clock()));
      if (Number(c.req.header('content-length') ?? 0) > 8_000) throw new Refusal('That’s too long.', 'too_long', 400);
    }
    await next();
  });

  // ---- groups and people ----

  app.post('/api/groups', async (c) => {
    const b = await body(c);
    const practice = b.practice === true;
    if (practice) testOnly();
    hurry((practice ? limits.practice : limits.groups).allow(ip(c), clock()));
    if (!isKey(b.key) || !isId(b.id)) throw new Refusal('Your browser couldn’t make a key. Try another browser.', 'bad_key', 400);
    const name = text(b.name, LIMITS.group);
    const opener = text(b.opener, LIMITS.name);
    const keys = b.keys === 3 ? 3 : 2;
    if (store.read(b.id)) throw new Refusal('Try that again.', 'taken');
    const proof = signed(b.key, words.open({ id: b.id, name }, opener, keys), b.sig);
    const { group, notes } = open({ id: b.id, name, keys, practice, opener, signed: proof }, clock());
    store.create(group, notes, clock());
    return c.json({ id: b.id, token: newSession(b.id, b.key) }, 201);
  });

  app.post('/api/groups/:id/join', async (c) => {
    hurry(limits.joins.allow(ip(c), clock()));
    const { id, g } = find(c);
    const b = await body(c);
    if (!isKey(b.key) || !isId(b.request)) throw new Refusal('Your browser couldn’t make a key. Try another browser.', 'bad_key', 400);
    const name = text(b.name, LIMITS.name);
    const proof = signed(b.key, words.join(g, name, b.request), b.sig);
    change(id, (x) => askToJoin(x, { id: b.request as string, name, signed: proof }, clock()));
    return c.json({ token: newSession(id, b.key) }, 201);
  });

  /** The group as this person may see it. With ?rev= it waits until there's something new. */
  app.get('/api/groups/:id', async (c) => {
    let { id, g, rev } = find(c);
    const key = whoIs(c, id);
    if (!key) return c.json({ rev, door: doorView(g), waiting: null });
    const seat = `${id} ${key}`;
    here.set(seat, clock());
    if (here.size > 20_000) for (const [k, t] of here) if (clock() - t > HERE) here.delete(k);
    if (g.card) keeper.watched(id);
    if (Number(c.req.query('rev')) === rev) {
      if (!(await store.news(id, holdMs, c.req.raw.signal))) return c.body(null, 204);
      here.set(seat, clock());
      ({ g, rev } = find(c));
    }
    if (!g.members.some((m) => m.key === key)) {
      const mine = g.requests.filter((r) => r.kind === 'let_in' && r.by === key).at(-1);
      return c.json({ rev, door: doorView(g), waiting: mine && mine.result !== 'let_in' ? { state: mine.state, result: mine.result ?? null } : { state: 'done', result: 'removed' } });
    }
    const toSeal = unsealed(id);
    const view = groupView(g, key, { book: store.book(id, 40), seals: store.seals(id), trouble: keeper.trouble.get(id)?.code ?? null, toSeal: toSeal && { n: toSeal.n, rpc: config.seal!.rpc }, now: clock() });
    return c.json({ rev, ...view, mode: config.mode, windowMinutes: config.windowMs / 60_000, calls: g.practice ? callsOf(id) : [] });
  });

  app.post('/api/groups/:id/remove', async (c) => {
    const { id, g, key } = insider(c);
    const b = await body(c);
    const target = member(g, String(b.target));
    const proof = signed(key, words.askRemove(g, { id: String(b.request), name: target.name, key: target.key }), b.sig);
    change(id, (x) => askToRemove(x, { id: String(b.request), target: target.key, signed: proof }, clock()));
    return c.json({ ok: true }, 201);
  });

  // ---- buying ----

  app.post('/api/groups/:id/ask', async (c) => {
    const { id, g, key, me } = insider(c);
    const b = await body(c);
    const buy = { id: String(b.request), what: text(b.what, LIMITS.what), where: text(b.where, LIMITS.where), cents: Number(b.cents), byName: me.name };
    const proof = signed(key, words.ask(g, buy), b.sig);
    change(id, (x) => ask(x, { ...buy, signed: proof }, clock()));
    return c.json({ ok: true }, 201);
  });

  app.post('/api/groups/:id/answer', async (c) => {
    const { id, g, key } = insider(c);
    const b = await body(c);
    const yes = b.yes === true;
    const r = request(g, String(b.request));
    const said =
      r.kind === 'buy' ? words.answerBuy(g, r, yes)
      : r.kind === 'let_in' ? words.answerJoin(g, { id: r.id, ...r.who }, yes)
      : words.answerRemove(g, { id: r.id, ...r.who }, yes);
    const proof = signed(key, said, b.sig);
    const now = clock();
    change(id, (x) => {
      const notes = answer(x, r.id, yes, proof, now);
      const after = request(x, r.id);
      // If the buyer is waiting on their page, the second key switches the card
      // on there and then. If they've gone, their minutes shouldn't run without them.
      if (mayOpen() && after.kind === 'buy' && after.state === 'ready' && !current(x, now) && now - (here.get(`${id} ${after.by}`) ?? -Infinity) < HERE) {
        start(x, after.id, after.by, now);
      }
      return notes;
    });
    if (g.card) void keeper.tend(id);
    return c.json({ ok: true });
  });

  app.post('/api/groups/:id/withdraw', async (c) => {
    const { id, g } = find(c);
    const key = whoIs(c, id);
    if (!key) throw new Refusal('This phone doesn’t have a key to this group.', 'no_key', 403);
    const b = await body(c);
    const proof = signed(key, words.withdraw(g, String(b.request)), b.sig);
    change(id, (x) => withdraw(x, String(b.request), proof));
    return c.json({ ok: true });
  });

  app.post('/api/groups/:id/use', async (c) => {
    const { id, key } = insider(c);
    const b = await body(c);
    if (!mayOpen()) throw new Refusal('We’re close to today’s limit on our free host, so cards stay locked until midnight UTC. Your yes still counts.', 'resting');
    change(id, (x) => start(x, String(b.request), key, clock()));
    void keeper.tend(id);
    return c.json({ ok: true });
  });

  app.post('/api/groups/:id/lock', async (c) => {
    const { id, g, key } = insider(c);
    const b = await body(c);
    const proof = signed(key, words.lock(g, String(b.request)), b.sig);
    change(id, (x) => lockNow(x, String(b.request), proof, clock()));
    await keeper.tend(id, true);
    return c.json({ ok: true });
  });

  /** The card's number, for the buyer, while it's on for them. Never stored and never logged. */
  app.get('/api/groups/:id/card', async (c) => {
    const { id, key } = insider(c);
    const mayLook = () => {
      const g = store.read(id)!.group;
      const on = current(g, clock());
      if (!on || on.state !== 'on' || on.by !== key || !g.card) {
        throw new Refusal('The number shows only to the buyer, while the card is on.', 'not_now', 403);
      }
      return g.card.id;
    };
    const cardId = mayLook();
    const [secrets, codes] = await forGroup(id, () => Promise.all([vibed.secrets(cardId), vibed.codes(cardId)]));
    mayLook();
    return c.json({ ...secrets, codes });
  });

  // ---- money in ----

  app.get('/api/prices', async (c) => c.json(await vibed.prices(clock())));

  app.post('/api/groups/:id/money', async (c) => {
    const { id, g, key, me } = insider(c);
    const cents = Number((await body(c)).cents);
    const { minCents } = await vibed.prices(clock());
    if (!Number.isSafeInteger(cents) || cents < minCents) throw new Refusal(`Put in at least $${(minCents / 100).toFixed(2)}.`, 'bad_amount', 400);
    if (cents > config.maxPayCents) throw new Refusal(`Up to $${config.maxPayCents / 100} at a time.`, 'bad_amount', 400);
    const purpose = canPay(g, key);
    // Two people pressing at once must not open two cards.
    if (paying.has(id)) throw new Refusal('Someone else is doing that right now. Try again in a moment.', 'busy');
    hurry(limits.payments.allow(id, clock()));
    paying.add(id);
    try {
      const made = await forGroup(id, () =>
        vibed.pay({ purpose, cents, groupId: id, label: g.name, ...(g.card ? { cardId: g.card.id } : {}) }, clock()),
      );
      change(id, (x) => addPayment(x, { ...made, by: key, byName: me.name }));
      void keeper.tend(id);
      return c.json({ id: made.id }, 201);
    } finally {
      paying.delete(id);
    }
  });

  app.get('/api/groups/:id/money/:payment/qr', (c) => {
    const { g } = insider(c);
    const p = g.payments.find((x) => x.id === c.req.param('payment'));
    if (!p) throw new Refusal('That payment isn’t here any more.', 'no_payment', 404);
    const qr = qrcode(0, 'M');
    qr.addData(p.solanaUrl || p.address);
    qr.make();
    const size = qr.getModuleCount();
    const dark: [number, number][] = [];
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (qr.isDark(y, x)) dark.push([x, y]);
    return c.json({ size, dark });
  });

  app.post('/api/groups/:id/money/:payment/drop', (c) => {
    const { id, key } = insider(c);
    change(id, (x) => dropPayment(x, c.req.param('payment'), key));
    return c.json({ ok: true });
  });

  // ---- pretending, with test money ----

  /**
   * Vibed's sandbox is full, so give this group the card of a practice group
   * that was left alone. Cards of real groups are never touched. The old group
   * keeps its card until the new money is on it, so a failure loses nothing.
   */
  const reuseCard = async (id: string, paymentId: string, ask: NewPayment) => {
    const now = clock();
    const watching = (g: Group) => g.members.some((m) => now - (here.get(`${g.id} ${m.key}`) ?? -Infinity) < HERE);
    const free = store.leftPractice(now - LEFT_ALONE).filter((g) => g.id !== id && !lending.has(g.id) && canLend(g, now) && !watching(g));
    // The name is printed on the card, so take one that fits if there is one.
    const from = free.find((g) => g.name === ask.label) ?? free[0];
    if (!from) throw new Refusal('Many people are trying this right now, and Vibed’s sandbox has no test cards left. Try again in a few minutes.', 'sandbox_full');
    const cardId = from.card!.id;
    lending.add(from.id);
    try {
      const seenBefore = await vibed.pretendToEmpty(cardId, clock());
      const made = await vibed.pay({ ...ask, purpose: 'topup', cardId }, clock());
      await vibed.pretendToPay(made.id);
      change(from.id, lend);
      change(id, (x) => replacePayment(x, paymentId, { ...made, purpose: 'card', seenBefore }));
    } catch (error) {
      void keeper.tend(from.id, true);
      throw error;
    } finally {
      lending.delete(from.id);
    }
  };

  app.post('/api/groups/:id/money/:payment/pretend', async (c) => {
    testOnly();
    const { id, g } = insider(c);
    const p = g.payments.find((x) => x.id === c.req.param('payment') && x.state === 'waiting');
    if (!p) throw new Refusal('That payment has already moved on.', 'settled');
    const wanted: NewPayment = { purpose: p.purpose, cents: p.cents, groupId: id, label: g.name, ...(g.card ? { cardId: g.card.id } : {}) };
    await forGroup(id, async () => {
      for (let left = 3, at = p.id; ; left--) {
        try {
          return await vibed.pretendToPay(at);
        } catch (error) {
          if (isFull(error)) return reuseCard(id, at, wanted);
          if (!(error instanceof VibedError) || error.code !== 'PAYMENT_NOT_FOUND' || !left) throw error;
          // Vibed's sandbox can lose a payment it has just made. It's test money, so make it again.
          const again = await vibed.pay(wanted, clock());
          change(id, (x) => replacePayment(x, at, again));
          at = again.id;
        }
      }
    });
    await keeper.tend(id, true);
    return c.json({ ok: true });
  });

  app.post('/api/groups/:id/shop', async (c) => {
    testOnly();
    const { id, g } = insider(c);
    if (!g.card) throw new Refusal('The group has no card yet.', 'no_card');
    hurry(limits.shops.allow(id, clock()));
    const b = await body(c);
    const where = text(b.where, 40) || 'Pretend shop';
    const cents = Number(b.cents);
    if (!Number.isSafeInteger(cents) || cents < 1 || cents > 1_000_000) throw new Refusal('Check the amount.', 'bad_amount', 400);
    const cardId = g.card.id;
    const { approved } = await forGroup(id, () => vibed.pretendToShop(cardId, where, cents));
    await keeper.tend(id, true);
    return c.json({ approved });
  });

  // ---- the book ----

  app.get('/api/groups/:id/book', (c) => {
    const { id, g } = insider(c);
    return c.json({
      group: { id, name: g.name }, members: g.members.map((m) => ({ key: m.key, name: m.name })),
      lines: store.book(id), seals: store.seals(id), rpc: config.seal?.rpc ?? null,
    });
  });

  const sealFor = async (c: Context) => {
    const { id } = insider(c);
    const b = await body(c);
    const line = unsealed(id);
    // Another member's browser was quicker, or the card has locked again since.
    if (!sealKey || !line || line.n !== b.n) return null;
    if (typeof b.blockhash !== 'string' || !isKey(b.blockhash)) throw new Refusal('That isn’t a blockhash.', 'bad_blockhash', 400);
    return { id, b, line, seal: signSeal(sealKey, b.blockhash, line.n, line.hash) };
  };

  app.post('/api/groups/:id/seal', async (c) => {
    const todo = await sealFor(c);
    if (!todo) return c.json({ done: true });
    hurry(limits.seals.allow(todo.id, clock()));
    return c.json(todo.seal);
  });

  /** A browser says it's delivered. Only our own signature is written down, and "Check the book" asks Solana itself. */
  app.post('/api/groups/:id/sealed', async (c) => {
    const todo = await sealFor(c);
    if (!todo) return c.json({ done: true });
    const { id, b, line, seal } = todo;
    if (b.tx !== seal.tx) throw new Refusal('That isn’t our seal.', 'not_ours', 403);
    store.addSeal(id, { ...line, tx: seal.tx, cluster: config.seal!.cluster, at: clock() });
    return c.json({ ok: true });
  });

  let totals = { at: 0, value: store.totals(config.countFrom) };
  app.get('/api/stats', (c) => {
    if (clock() - totals.at > 60_000) totals = { at: clock(), value: store.totals(config.countFrom) };
    return c.json({ ...totals.value, mode: config.mode });
  });

  // ---- Vibed's webhooks ----

  app.post('/webhooks/vibed', async (c) => {
    if (!config.webhookSecret) return c.json({ error: { code: 'off', message: 'No webhook secret is set.' } }, 404);
    const raw = await c.req.text();
    const expected = createHmac('sha256', config.webhookSecret).update(raw).digest('hex');
    if (!sameSecret(expected, c.req.header('x-vibed-signature') ?? '')) return c.json({ error: { code: 'bad_signature', message: 'Wrong signature.' } }, 401);
    let event: { data?: { card_id?: unknown; payment?: { id?: unknown } } } = {};
    try {
      event = JSON.parse(raw);
    } catch {
      return c.json({ error: { code: 'bad_json', message: 'Not JSON.' } }, 400);
    }
    // An event is only a nudge. What happened is read from the API, so a repeated
    // or out-of-order event can't record anything twice.
    const id = store.groupOfCard(String(event?.data?.card_id ?? '')) ?? store.groupOfPayment(String(event?.data?.payment?.id ?? ''));
    if (id) void keeper.tend(id, true);
    return c.json({ ok: true });
  });

  app.get('/healthz', (c) => c.json({ ok: true, mode: config.mode, sealing: !!config.seal }));

  // ---- pages ----

  const page = (html: string) => {
    const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
    return html
      .replaceAll('{{url}}', escape(config.publicUrl))
      .replaceAll('{{mode}}', config.mode)
      .replaceAll('{{minutes}}', String(config.windowMs / 60_000))
      .replaceAll('{{repo}}', escape(config.repoUrl || 'https://github.com'))
      .replaceAll('{{repoHidden}}', config.repoUrl ? '' : 'hidden');
  };
  const pages = { home: page(views.home), group: page(views.group), practice: page(views.practice), lost: page(views.lost) };

  app.get('/', (c) => c.html(pages.home));
  app.get('/try', (c) => (config.mode === 'live' ? c.redirect('/') : c.html(pages.practice)));
  app.get('/g/:id', (c) => {
    c.header('x-robots-tag', 'noindex');
    return store.read(c.req.param('id')) ? c.html(pages.group) : c.html(pages.lost, 404);
  });

  if (files) app.use('/*', async (c, next) => {
    await next();
    if (c.res.ok) c.header('cache-control', c.req.path.startsWith('/fonts/') ? 'public, max-age=31536000, immutable' : 'no-cache');
  }, files);

  app.notFound((c) => (c.req.path.startsWith('/api/') ? c.json({ error: { code: 'not_found', message: 'Nothing here.' } }, 404) : c.html(pages.lost, 404)));

  return app;
}
