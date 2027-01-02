import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Person, world } from './helpers.ts';

const MINUTES = 60_000;

/** A sandbox with room for two cards: one practice group has one, one real group has the other. */
async function full() {
  const w = await world();
  w.bank.room = 2;
  const ada = new Person('Ada');
  const bola = new Person('Bola');
  const old = await w.open(ada, 'Hack team', 2, true);
  await w.letIn(old, bola, ada);
  await w.fund(old, ada, 5000);
  const real = await w.ready();
  const eve = new Person('Eve');
  const fresh = await w.open(eve, 'Hack team', 2, true);
  const start = async () => {
    const made = await w.call(eve, 'POST', `/api/groups/${fresh.id}/money`, { cents: 4000 });
    return w.call(eve, 'POST', `/api/groups/${fresh.id}/money/${made.body.id}/pretend`);
  };
  return { ...w, ada, bola, old, real, eve, fresh, start };
}

test('when the sandbox is full, a new group gets the card of a practice group left alone', async () => {
  const w = await full();
  // Something was bought and something stopped on it before. None of that is the new group's business.
  const { buy } = await w.askFor(w.old, w.ada);
  await w.answer(w.old, w.bola, buy);
  await w.call(w.ada, 'POST', `/api/groups/${w.old.id}/use`, { request: buy.id });
  await w.settle(w.old);
  await w.shop(w.old, w.ada, 2000);
  const cardId = w.store.read(w.old.id)!.group.card!.id;
  await w.later(16 * MINUTES, w.old);
  await w.later(16 * MINUTES);

  assert.equal((await w.start()).status, 200);
  const v = await w.see(w.fresh, w.eve);
  assert.equal(v.card.lock, 'locked');
  assert.equal(v.card.cents, 4000, 'only the new money is on it');
  assert.equal(w.bank.cards.get(cardId)!.frozen, true);
  assert.equal(w.store.groupOfCard(cardId), w.fresh.id, 'news about the card goes to its new group');
  const kinds = w.store.book(w.fresh.id).map((l) => l.kind);
  assert.ok(kinds.includes('card_reused') && !kinds.includes('card_made'));
  assert.ok(!kinds.some((k) => ['stopped', 'surprise', 'spent', 'refund', 'declined', 'found_open'].includes(k)), kinds.join());
  assert.equal(w.store.read(w.old.id)!.group.card, null);
  assert.equal(w.store.book(w.old.id).at(-1)!.kind, 'card_lent');
  assert.equal(w.bank.cards.size, 2);
  // And it works like any other card.
  assert.equal((await w.shop(w.fresh, w.eve, 500)).body.approved, false);
});

test('a real group never loses its card, and neither does a practice group in use', async () => {
  const w = await full();
  const before = structuredClone([...w.bank.cards.values()]);
  const r = await w.start();
  assert.equal(r.body.error.code, 'sandbox_full');
  assert.deepEqual([...w.bank.cards.values()], before);

  await w.later(60 * MINUTES);
  // Someone opens the old practice group's page again.
  await w.see(w.old, w.ada);
  assert.equal((await w.start().then(() => w.see(w.fresh, w.eve))).card, null);
  assert.ok(w.store.read(w.old.id)!.group.card);
  assert.ok(w.store.read(w.real.g.id)!.group.card);
});

test('if reusing a card fails halfway, it stays locked with its old group and can be tried again', async () => {
  const w = await full();
  await w.later(60 * MINUTES);
  const made = await w.call(w.eve, 'POST', `/api/groups/${w.fresh.id}/money`, { cents: 4000 });
  const pretend = () => w.call(w.eve, 'POST', `/api/groups/${w.fresh.id}/money/${made.body.id}/pretend`);
  w.bank.trouble.push({ path: /^POST \/payments$/, status: 503, code: 'DOWN', times: 3 });
  assert.equal((await pretend()).status, 502);
  await w.keeper.idle();
  const held = w.store.read(w.old.id)!.group.card!;
  assert.equal(w.bank.cards.get(held.id)!.frozen, true);
  await w.later(60 * MINUTES);
  assert.equal((await pretend()).status, 200);
  assert.equal((await w.see(w.fresh, w.eve)).card.cents, 4000);
});
