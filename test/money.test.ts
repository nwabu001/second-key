import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import { Person, world } from './helpers.ts';

test('the price is Vibed’s own, to the cent', async () => {
  const w = await world();
  const ada = new Person('Ada');
  const g = await w.open(ada);
  await w.call(ada, 'POST', `/api/groups/${g.id}/money`, { cents: 4000 });
  const [p] = (await w.see(g, ada)).payments;
  // $10.05 for the card, $40.00, 3.8% of it, and $0.10.
  assert.equal(p.payCents, 1005 + 4000 + 152 + 10);
  assert.equal(p.solanaUrl, '', 'the sandbox gives no link, so nobody can send it real USDC');
});

test('the first payment opens one card, however many people press', async () => {
  const w = await world();
  const ada = new Person('Ada');
  const bola = new Person('Bola');
  const g = await w.open(ada);
  await w.letIn(g, bola, ada);
  const tries = await Promise.all([ada, bola].map((p) => w.call(p, 'POST', `/api/groups/${g.id}/money`, { cents: 1000 })));
  assert.deepEqual(tries.map((t) => t.status).sort(), [201, 409]);
  assert.equal(w.bank.payments.size, 1);
});

test('everyone’s money is counted, and later payments top up the same card', async () => {
  const w = await world();
  const { g, ada, bola } = await w.ready();
  await w.fund(g, bola, 2500);
  const v = await w.see(g, ada);
  assert.equal(v.card.cents, 7500);
  assert.deepEqual(v.members.map((m: any) => m.in), [5000, 2500]);
  assert.equal(w.bank.cards.size, 1);
});

test('a payment that lands on its own is noticed without anyone pressing', async () => {
  const w = await world();
  const ada = new Person('Ada');
  const g = await w.open(ada);
  const made = await w.call(ada, 'POST', `/api/groups/${g.id}/money`, { cents: 1000 });
  await w.vibed.pretendToPay(made.body.id);
  await w.later(5000, g);
  assert.equal((await w.see(g, ada)).card.lock, 'locked');
});

test('an old first payment that gets paid late opens a second card, which is locked and reported', async () => {
  const w = await world();
  const ada = new Person('Ada');
  const g = await w.open(ada);
  const old = await w.call(ada, 'POST', `/api/groups/${g.id}/money`, { cents: 1000 });
  await w.call(ada, 'POST', `/api/groups/${g.id}/money/${old.body.id}/drop`);
  await w.fund(g, ada, 2000);
  await w.vibed.pretendToPay(old.body.id);
  await w.later(5000, g);
  assert.equal(w.bank.cards.size, 2);
  assert.ok([...w.bank.cards.values()].every((c) => c.frozen));
  assert.ok((await w.see(g, ada)).book.some((l: any) => l.kind === 'second_card'));
});

test('underpaid money is reported and not counted', async () => {
  const w = await world();
  const { g, ada } = await w.ready();
  const made = await w.call(ada, 'POST', `/api/groups/${g.id}/money`, { cents: 1000 });
  w.bank.payments.get(made.body.id)!.status = 'underpaid';
  await w.later(5000, g);
  const v = await w.see(g, ada);
  assert.equal(v.members[0].in, 5000);
  assert.equal(v.book.at(-1).kind, 'money_stuck');
});

test('amounts have to make sense', async () => {
  const w = await world();
  const { g, ada } = await w.ready();
  for (const cents of [0, -500, 499, 12.5, 50_001, '1000x', null, 1e15]) {
    assert.equal((await w.call(ada, 'POST', `/api/groups/${g.id}/money`, { cents })).status, 400, String(cents));
  }
  assert.equal((await w.askFor(g, ada, 5001)).body.error.code, 'too_much');
  assert.equal((await w.askFor(g, ada, 10)).body.error.code, 'bad_amount');
});

test('the card number shows to the buyer alone, only while the card is on', async () => {
  const w = await world();
  const { g, ada, bola } = await w.ready();
  const look = (p: Person) => w.call(p, 'GET', `/api/groups/${g.id}/card`);
  assert.equal((await look(ada)).status, 403);
  const { buy } = await w.askFor(g, ada);
  await w.see(g, ada);
  assert.equal((await look(ada)).status, 403);
  await w.answer(g, bola, buy);
  await w.settle(g);
  w.bank.codes.push({ code: '482913', kind: 'payment_3ds', received_at: new Date(w.clock()).toISOString() });
  const shown = await look(ada);
  assert.match(shown.body.number, /^\d{16}$/);
  assert.equal(shown.body.codes[0].code, '482913');
  assert.equal(shown.headers.get('cache-control'), 'no-store');
  assert.equal((await look(bola)).status, 403);
  await w.shop(g, ada, 2000);
  assert.equal((await look(ada)).status, 403);
  const kept = JSON.stringify([w.store.read(g.id), w.store.book(g.id), (await w.see(g, ada))]);
  assert.ok(!kept.includes(shown.body.number) && !kept.includes('482913'));
});

test('a signed webhook wakes the group; a forged or repeated one changes nothing', async () => {
  const secret = 'whsec_test';
  const w = await world({ env: { VIBED_WEBHOOK_SECRET: secret } });
  const { g, ada } = await w.ready();
  const cardId = w.store.read(g.id)!.group.card!.id;
  await w.vibed.pretendToShop(cardId, 'Netflix', 1599);
  const raw = JSON.stringify({ id: 'evt_1', type: 'card.transaction', data: { card_id: cardId } });
  const send = (sig: string) => w.call(null, 'POST', '/webhooks/vibed', raw, { 'x-vibed-signature': sig });
  assert.equal((await send('0'.repeat(64))).status, 401);
  assert.equal((await send('')).status, 401);
  assert.equal((await w.see(g, ada)).stopped, 0);
  const good = createHmac('sha256', secret).update(raw).digest('hex');
  for (let i = 0; i < 3; i++) assert.equal((await send(good)).status, 200);
  await w.settle(g);
  assert.equal((await w.see(g, ada)).stopped, 1);
});

test('live mode has its own switch, and none of the pretend buttons', async () => {
  await assert.rejects(world({ env: { VIBED_API_KEY: 'vbd_live_x' } }), /LIVE_MONEY/);
  await assert.rejects(world({ env: { VIBED_API_KEY: 'vbd_live_x', LIVE_MONEY: 'yes' } }), /WEBHOOK_SECRET/);
  await assert.rejects(world({ env: { VIBED_API_KEY: 'sk_x' } }), /vbd_test_/);
  const w = await world({ env: { VIBED_API_KEY: 'vbd_live_x', LIVE_MONEY: 'yes', VIBED_WEBHOOK_SECRET: 's' } });
  const ada = new Person('Ada');
  const g = await w.open(ada);
  const made = await w.call(ada, 'POST', `/api/groups/${g.id}/money`, { cents: 1000 });
  assert.equal((await w.call(ada, 'POST', `/api/groups/${g.id}/money/${made.body.id}/pretend`)).body.error.code, 'test_only');
  assert.equal((await w.shop(g, ada, 100)).body.error.code, 'test_only');
  await assert.rejects(w.open(ada, 'Practice', 2, true), /test_only/);
  assert.equal((await w.call(null, 'GET', '/try')).status, 302);
});

test('Vibed being down is said plainly and charges nothing', async () => {
  const w = await world();
  const { g, ada } = await w.ready();
  w.bank.trouble.push({ path: /POST \/payments/, status: 503, code: 'UNAVAILABLE', times: 3 });
  const r = await w.call(ada, 'POST', `/api/groups/${g.id}/money`, { cents: 1000 });
  assert.equal(r.status, 502);
  assert.match(r.body.error.message, /Nothing was charged/);
  assert.equal((await w.see(g, ada)).payments.length, 0);
});

test('a payment whose answer is lost is made once', async () => {
  const w = await world();
  const { g, ada } = await w.ready();
  // The first answer is lost after the work is done; the retry carries the same Idempotency-Key.
  w.bank.trouble.push({ path: /POST \/sandbox\/cards/, status: 500, code: 'INTERNAL', times: 1 });
  await w.shop(g, ada, 1000);
  assert.equal((await w.see(g, ada)).stopped, 1);
});

test('a test payment Vibed loses is made again, and one that stays lost says so', async () => {
  const w = await world();
  const ada = new Person('Ada');
  const g = await w.open(ada);
  const lose = async () => {
    const made = await w.call(ada, 'POST', `/api/groups/${g.id}/money`, { cents: 2000 });
    await w.settle(g);
    w.bank.payments.delete(made.body.id);
    return made.body.id as string;
  };
  const id = await lose();
  assert.equal((await w.call(ada, 'POST', `/api/groups/${g.id}/money/${id}/pretend`)).status, 200);
  const v = await w.see(g, ada);
  assert.equal(v.card.cents, 2000);
  assert.equal(v.card.lock, 'locked');
  assert.equal(w.bank.cards.size, 1);

  await lose();
  await w.later(61_000, g);
  const after = await w.see(g, ada);
  assert.equal(after.trouble, null);
  assert.equal(after.payments.length, 0);
  assert.ok(after.book.some((l: any) => l.kind === 'money_stuck'));
});
