import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Lane, LOCK, LOOK, PERSON } from '../src/vibed/lane.ts';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('calls go one at a time, locks first', async () => {
  const lane = new Lane();
  const order: string[] = [];
  let running = 0;
  const job = (name: string) => async () => {
    assert.equal(++running, 1, 'two at once');
    order.push(name);
    await wait(5);
    running--;
  };
  await Promise.all([
    lane.run(LOOK, job('first')), lane.run(LOOK, job('look')), lane.run(PERSON, job('person')),
    lane.run(LOCK, job('lock')), lane.run(LOCK, job('lock 2')), lane.run(PERSON, job('person 2')),
  ]);
  assert.deepEqual(order, ['first', 'lock', 'lock 2', 'person', 'person 2', 'look']);
});

test('a call that fails lets the next one through', async () => {
  const lane = new Lane();
  await assert.rejects(lane.run(PERSON, () => Promise.reject(new Error('no'))));
  assert.equal(await lane.run(LOOK, async () => 7), 7);
});

test('a lock does not wait for ever behind a call that hangs', async () => {
  const lane = new Lane(20);
  void lane.run(LOOK, () => new Promise(() => {}));
  assert.equal(await lane.run(LOCK, async () => 'locked'), 'locked');
});

test('what the sandbox loses is noticed and done again, but never with real money', async () => {
  const { Vibed } = await import('../src/vibed/client.ts');
  const { standin } = await import('../src/vibed/standin.ts');
  const lossy = (lane: Lane | null) => {
    const bank = standin();
    let losing = 0;
    const vibed = new Vibed({
      base: 'http://standin/api/v1', key: 'vbd_test_x', lane, pauseMs: 1,
      // Every other write is answered and then forgotten.
      fetch: async (url, init) => {
        const path = new URL(url).pathname;
        const lose = init.method === 'POST' && losing++ % 2 === 0;
        const cards = structuredClone([...bank.cards]);
        const payments = structuredClone([...bank.payments]);
        const answer = await bank.fetch(url, init);
        if (lose && path) {
          bank.cards.clear();
          bank.payments.clear();
          for (const [k, v] of cards) bank.cards.set(k, v);
          for (const [k, v] of payments) bank.payments.set(k, v);
        }
        return answer;
      },
    });
    return { bank, vibed };
  };
  const { bank, vibed } = lossy(new Lane());
  const p = await vibed.pay({ purpose: 'card', cents: 2000, groupId: 'g', label: 'G' }, 0);
  await vibed.pretendToPay(p.id);
  const { cardId } = await vibed.payment(p.id);
  assert.equal((await vibed.setLock(cardId, 'frozen')).frozen, true);
  assert.equal(bank.cards.get(cardId)!.frozen, true);
  assert.equal((await vibed.pretendToShop(cardId, 'Netflix', 500)).approved, false);
  assert.equal((await vibed.transactions(cardId, 0)).filter((t) => t.where === 'NETFLIX').length, 1);

  const real = lossy(null);
  await real.vibed.pay({ purpose: 'card', cents: 2000, groupId: 'g', label: 'G' }, 0);
  assert.equal(real.bank.calls.filter((c) => c === 'POST /payments').length, 1);
});
