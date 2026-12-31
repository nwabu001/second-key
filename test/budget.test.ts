import assert from 'node:assert/strict';
import { test } from 'node:test';
import { world } from './helpers.ts';

test('when the free host is near its daily limit no card is switched on, and the yes keeps', async () => {
  let fine = false;
  const w = await world({ mayOpen: () => fine });
  const { g, ada, bola } = await w.ready();
  const { buy } = await w.askFor(g, ada);
  await w.see(g, ada);
  await w.answer(g, bola, buy);
  await w.settle(g);
  assert.equal(w.frozen(g), true);
  assert.equal((await w.call(ada, 'POST', `/api/groups/${g.id}/use`, { request: buy.id })).body.error.code, 'resting');
  fine = true;
  assert.equal((await w.call(ada, 'POST', `/api/groups/${g.id}/use`, { request: buy.id })).status, 200);
  await w.settle(g);
  assert.equal(w.frozen(g), false);
});

test('a wake-up is booked before the card is switched on, and again for the end of the window', async () => {
  const { Keeper } = await import('../src/keeper.ts');
  const w = await world();
  const { g, ada, bola } = await w.ready();
  const { buy } = await w.askFor(g, ada);
  await w.see(g, ada);
  // The buyer's page is closed by now, so the yes waits and nothing calls Vibed yet.
  await w.later(60_000);
  await w.answer(g, bola, buy);
  await w.settle(g);
  const { start } = await import('../src/group.ts');
  w.store.change(g.id, w.clock(), (x) => start(x, buy.id, ada.key, w.clock()));

  const woken: { at: number; frozen: boolean }[] = [];
  const keeper = new Keeper({ store: w.store, vibed: w.vibed, windowMs: 600_000, clock: w.clock, wake: (at) => woken.push({ at, frozen: w.frozen(g) }) });
  await keeper.tend(g.id);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(w.frozen(g), false);
  assert.ok(woken.some((x) => x.frozen && x.at <= w.clock() + 10_000), 'nothing was booked while the card was still frozen');
  assert.ok(woken.at(-1)!.at <= w.clock() + 600_000);
});

test('a lock that was forgotten is found by the watchdog’s round', async () => {
  const { Keeper } = await import('../src/keeper.ts');
  const w = await world();
  const { g, ada, bola } = await w.ready();
  const { buy } = await w.askFor(g, ada);
  await w.see(g, ada);
  await w.answer(g, bola, buy);
  await w.settle(g);
  assert.equal(w.frozen(g), false);
  // A keeper that remembers nothing and was never told to wake.
  const blank = new Keeper({ store: w.store, vibed: w.vibed, windowMs: 600_000, clock: w.clock });
  await w.later(601_000);
  assert.equal(blank.audit(), true);
  blank.sweep();
  await blank.idle();
  assert.equal(w.frozen(g), true);
  await w.later(200_000);
  assert.equal(blank.audit(), false);
});
