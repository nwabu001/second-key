import assert from 'node:assert/strict';
import { test } from 'node:test';
import { words } from '../public/shared/words.js';
import { Person, world } from './helpers.ts';

const MIN = 60_000;

test('a new card is locked before anyone can use it', async () => {
  const w = await world();
  const { g, ada } = await w.ready();
  assert.equal(w.frozen(g), true);
  const v = await w.see(g, ada);
  assert.equal(v.card.lock, 'locked');
  assert.equal(v.card.cents, 5000);
});

test('asking alone never unlocks the card', async () => {
  const w = await world();
  const { g, ada } = await w.ready();
  const { buy, status } = await w.askFor(g, ada);
  assert.equal(status, 201);
  assert.equal((await w.answer(g, ada, buy)).body.error.code, 'own_request');
  assert.equal((await w.call(ada, 'POST', `/api/groups/${g.id}/use`, { request: buy.id })).body.error.code, 'not_ready');
  await w.settle(g);
  assert.equal(w.frozen(g), true);
});

test('the second key switches it on for a waiting buyer, and buying locks it', async () => {
  const w = await world();
  const { g, ada, bola } = await w.ready();
  const { buy } = await w.askFor(g, ada);
  await w.see(g, ada);
  await w.answer(g, bola, buy);
  await w.settle(g);
  assert.equal(w.frozen(g), false);
  const on = await w.see(g, ada);
  assert.equal(on.card.lock, 'on');
  assert.equal(on.requests[0].until, w.clock() + 10 * MIN);

  assert.equal((await w.shop(g, ada, 1950)).body.approved, true);
  assert.equal(w.frozen(g), true);
  const after = await w.see(g, ada);
  assert.equal(after.card.lock, 'locked');
  assert.equal(after.card.cents, 3050);
  assert.equal(after.recent[0].result, 'bought');
  assert.equal(after.members[0].out, 1950);
});

test('if the buyer has left the page, the minutes wait for them', async () => {
  const w = await world();
  const { g, ada, bola } = await w.ready();
  const { buy } = await w.askFor(g, ada);
  await w.see(g, ada);
  await w.later(5 * MIN);
  await w.answer(g, bola, buy);
  await w.settle(g);
  assert.equal(w.frozen(g), true);
  assert.equal((await w.see(g, ada)).requests[0].state, 'ready');
  assert.equal((await w.call(bola, 'POST', `/api/groups/${g.id}/use`, { request: buy.id })).body.error.code, 'not_yours');
  await w.call(ada, 'POST', `/api/groups/${g.id}/use`, { request: buy.id });
  await w.settle(g);
  assert.equal(w.frozen(g), false);
});

test('time runs out and the card locks', async () => {
  const w = await world();
  const { g, ada, bola } = await w.ready();
  const { buy } = await w.askFor(g, ada);
  await w.see(g, ada);
  await w.answer(g, bola, buy);
  await w.settle(g);
  await w.later(10 * MIN - 1, g);
  assert.equal(w.frozen(g), false);
  await w.later(1, g);
  assert.equal(w.frozen(g), true);
  const v = await w.see(g, ada);
  assert.equal(v.recent[0].result, 'nothing');
  assert.equal(v.card.lock, 'locked');
});

test('anyone in the group can lock it early', async () => {
  const w = await world();
  const { g, ada, bola } = await w.ready();
  const { buy } = await w.askFor(g, ada);
  await w.see(g, ada);
  await w.answer(g, bola, buy);
  await w.settle(g);
  const r = await w.call(bola, 'POST', `/api/groups/${g.id}/lock`, { request: buy.id, sig: bola.sign(words.lock(g, buy.id)) });
  assert.equal(r.status, 200);
  assert.equal(w.frozen(g), true);
});

test('a locked card turns shops down and the book says so', async () => {
  const w = await world();
  const { g, bola } = await w.ready();
  assert.equal((await w.shop(g, bola, 1599, 'Netflix')).body.approved, false);
  const v = await w.see(g, bola);
  assert.equal(v.stopped, 1);
  assert.equal(v.book.at(-1).kind, 'stopped');
  assert.equal(v.card.cents, 5000);
});

test('a $1 test charge does not use up the yes, and a decline leaves the card on', async () => {
  const w = await world();
  const { g, ada, bola } = await w.ready();
  const { buy } = await w.askFor(g, ada);
  await w.see(g, ada);
  await w.answer(g, bola, buy);
  await w.settle(g);
  await w.shop(g, ada, 100);
  assert.equal(w.frozen(g), false);
  await w.shop(g, ada, 9900);
  assert.equal(w.frozen(g), false);
  assert.equal((await w.see(g, ada)).requests[0].declines.length, 1);
  await w.shop(g, ada, 2000);
  assert.equal(w.frozen(g), true);
});

test('spending more than agreed is written down', async () => {
  const w = await world();
  const { g, ada, bola } = await w.ready();
  const { buy } = await w.askFor(g, ada, 2000);
  await w.see(g, ada);
  await w.answer(g, bola, buy);
  await w.settle(g);
  await w.shop(g, ada, 2600);
  const spent = (await w.see(g, bola)).book.find((l: any) => l.kind === 'spent');
  assert.equal(spent.data.over, 600);
});

test('a freeze Vibed drops is tried again, and the page never claims it is locked', async () => {
  const w = await world();
  const { g, ada, bola } = await w.ready();
  const { buy } = await w.askFor(g, ada);
  await w.see(g, ada);
  await w.answer(g, bola, buy);
  await w.settle(g);
  w.bank.trouble.push({ path: /POST .*\/freeze/, status: 503, code: 'PROVIDER_BUSY', times: 6 });
  await w.later(10 * MIN, g);
  const during = await w.see(g, ada);
  assert.equal(w.frozen(g), false);
  assert.equal(during.card.lock, 'locking');
  assert.equal(during.trouble, 'PROVIDER_BUSY');
  await w.later(3000, g);
  assert.equal(w.frozen(g), true);
  const after = await w.see(g, ada);
  assert.equal(after.card.lock, 'locked');
  assert.equal(after.trouble, null);
});

test('an unfreeze whose answer is lost ends with the card locked and the yes still good', async () => {
  const w = await world();
  const { g, ada, bola } = await w.ready();
  const { buy } = await w.askFor(g, ada);
  await w.see(g, ada);
  w.bank.trouble.push({ path: /POST .*\/unfreeze/, status: 500, code: 'INTERNAL', times: 3, quiet: true });
  await w.answer(g, bola, buy);
  await w.settle(g);
  assert.equal(w.frozen(g), true);
  const v = await w.see(g, ada);
  assert.equal(v.requests[0].state, 'ready');
  await w.call(ada, 'POST', `/api/groups/${g.id}/use`, { request: buy.id });
  await w.settle(g);
  assert.equal(w.frozen(g), false);
});

test('a card switched on from outside is locked again and reported', async () => {
  const w = await world();
  const { g, ada } = await w.ready();
  w.bank.cards.values().next().value!.frozen = false;
  await w.later(MIN);
  await w.keeper.tend(g.id, true);
  assert.equal(w.frozen(g), true);
  assert.ok((await w.see(g, ada)).book.some((l: any) => l.kind === 'found_open'));
});

test('only one purchase uses the card at a time', async () => {
  const w = await world();
  const { g, ada, bola } = await w.ready();
  const one = await w.askFor(g, ada, 1000, 'Domain', 'namecheap.com');
  const two = await w.askFor(g, bola, 1200, 'Fonts', 'fonts.com');
  await w.see(g, ada);
  await w.see(g, bola);
  await w.answer(g, bola, one.buy);
  await w.answer(g, ada, two.buy);
  await w.settle(g);
  const v = await w.see(g, bola);
  assert.deepEqual(v.requests.map((r: any) => r.state), ['on', 'ready']);
  assert.equal((await w.call(bola, 'POST', `/api/groups/${g.id}/use`, { request: two.buy.id })).body.error.code, 'in_use');
  await w.shop(g, ada, 1000);
  await w.call(bola, 'POST', `/api/groups/${g.id}/use`, { request: two.buy.id });
  await w.settle(g);
  await w.shop(g, bola, 1200);
  const end = await w.see(g, bola);
  assert.deepEqual(end.members.map((m: any) => m.out), [1000, 1200]);
  assert.equal(w.frozen(g), true);
});

test('three-key groups need three people', async () => {
  const w = await world();
  const { g, ada, bola } = await w.ready(3);
  assert.equal((await w.askFor(g, ada)).body.error.code, 'too_few');
  const chidi = new Person('Chidi');
  await w.letIn(g, chidi, ada, bola);
  const { buy } = await w.askFor(g, ada);
  await w.see(g, ada);
  await w.answer(g, bola, buy);
  await w.settle(g);
  assert.equal(w.frozen(g), true);
  await w.answer(g, chidi, buy);
  await w.settle(g);
  assert.equal(w.frozen(g), false);
});

test('the server coming back after a crash still locks a card left on', async () => {
  const w = await world();
  const { g, ada, bola } = await w.ready();
  const { buy } = await w.askFor(g, ada);
  await w.see(g, ada);
  await w.answer(g, bola, buy);
  await w.settle(g);
  await w.later(60 * MIN);
  const { Keeper } = await import('../src/keeper.ts');
  const reborn = new Keeper({ store: w.store, vibed: w.vibed, windowMs: 10 * MIN, clock: w.clock });
  reborn.start();
  await new Promise((r) => setTimeout(r, 700));
  await reborn.stop();
  assert.equal(w.frozen(g), true);
});

test('dying halfway through switching a card on never gives it extra minutes', async () => {
  const w = await world();
  const { g, ada, bola } = await w.ready();
  const { buy } = await w.askFor(g, ada);
  await w.later(MIN);
  await w.answer(g, bola, buy);
  await w.settle(g);
  const { start } = await import('../src/group.ts');
  const { Keeper } = await import('../src/keeper.ts');
  w.store.change(g.id, w.clock(), (x) => start(x, buy.id, ada.key, w.clock()));
  // Vibed switched it on, and then we were gone for an hour before writing that down.
  w.bank.cards.values().next().value!.frozen = false;
  await w.later(60 * MIN);
  const reborn = new Keeper({ store: w.store, vibed: w.vibed, windowMs: 10 * MIN, clock: w.clock });
  reborn.resume();
  reborn.sweep();
  await reborn.stop();
  assert.equal(w.frozen(g), true);
  const v = await w.see(g, ada);
  assert.equal(v.card.lock, 'locked');
  assert.equal(v.requests[0].state, 'ready');
});

test('while Vibed is down the keeper slows down, but not while a card may be on', async () => {
  const w = await world();
  const { g, ada, bola } = await w.ready();
  const failing = { path: /cards/, status: 503, code: 'PROVIDER_BUSY', times: 1e9 };
  const { buy } = await w.askFor(g, ada);
  await w.see(g, ada);
  await w.answer(g, bola, buy);
  await w.settle(g);
  w.bank.trouble.push(failing);
  for (let i = 0; i < 6; i++) await w.later(2 * MIN, g);
  failing.times = 0;
  await w.later(10_000);
  w.keeper.start();
  await new Promise((r) => setTimeout(r, 700));
  await w.keeper.stop();
  assert.equal(w.frozen(g), true);
});

test('a card Vibed has forgotten is said plainly', async () => {
  const w = await world();
  const { g, ada } = await w.ready();
  w.bank.cards.clear();
  await w.keeper.tend(g.id, true);
  assert.equal((await w.see(g, ada)).trouble, 'CARD_NOT_FOUND');
});
