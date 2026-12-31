import assert from 'node:assert/strict';
import { test } from 'node:test';
import { words } from '../public/shared/words.js';
import { randomId } from '../src/keys.ts';
import { Person, world } from './helpers.ts';

/** Small, repeatable random numbers. */
const dice = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

for (const keys of [2, 3] as const) {
  test(`whatever anyone does, a ${keys}-key card is only on with ${keys} members’ yes`, async () => {
    let timesOn = 0;
    for (let seed = 1; seed <= 12; seed++) {
      const roll = dice(seed * 1000 + keys);
      const pick = <T>(list: T[]): T => list[Math.floor(roll() * list.length)]!;
      const w = await world({ windowMinutes: 3 });
      const people = ['Ada', 'Bola', 'Chidi', 'Dayo', 'Efe'].map((n) => new Person(n));
      const g = await w.open(people[0]!, 'Fuzz', keys);
      await w.letIn(g, people[1]!, people[0]!);
      await w.letIn(g, people[2]!, people[0]!, people[1]!);
      await w.fund(g, people[0]!, 20_000);
      for (let i = 0; i < 70; i++) {
        const who = pick(people);
        const open = w.store.read(g.id)!.group.requests.filter((r) => r.state !== 'done');
        const r = open.length ? pick(open) : null;
        const act = Math.floor(roll() * 12);
        if (act <= 1) await w.askFor(g, who, 100 + Math.floor(roll() * 3000), `Thing ${i}`);
        else if (act <= 5 && r?.kind === 'buy') await w.answer(g, who, r, roll() < 0.8);
        else if (act <= 5 && r && r.kind !== 'buy') await w.answerDoor(g, who, { id: r.id, ...r.who }, roll() < 0.8, r.kind);
        else if (act === 6 && r) await w.call(who, 'POST', `/api/groups/${g.id}/use`, { request: r.id });
        else if (act === 7 && r) await w.call(who, 'POST', `/api/groups/${g.id}/lock`, { request: r.id, sig: who.sign(words.lock(g, r.id)) });
        else if (act === 8) await w.shop(g, who, 50 + Math.floor(roll() * 4000));
        else if (act === 9) await w.knock(g, who);
        else if (act === 10) {
          const target = pick(people);
          const request = randomId();
          await w.call(who, 'POST', `/api/groups/${g.id}/remove`, { request, target: target.key, sig: who.sign(words.askRemove(g, { id: request, name: target.name, key: target.key })) });
        } else await w.see(g, who);
        if (roll() < 0.1) w.bank.trouble.push({ path: /freeze/, status: 503, code: 'PROVIDER_BUSY', times: 1 + Math.floor(roll() * 5), quiet: roll() < 0.5 });
        if (roll() < 0.2) await w.later(Math.floor(roll() * 200_000));
        await w.settle(g);
        await w.settle(g);

        const now = w.store.read(g.id)!.group;
        const where = `seed ${seed}, step ${i}`;
        assert.ok(now.members.length >= Math.min(keys, 3), where);
        if (now.card!.lock === 'locked') assert.equal(w.frozen(g), true, `${where}: says locked but isn’t`);
        if (!w.frozen(g) && now.card!.lock === 'on') {
          timesOn++;
          const on = now.requests.filter((x) => x.kind === 'buy' && x.state === 'on');
          assert.equal(on.length, 1, where);
          const yes = new Set(on[0]!.yes.filter((k) => now.members.some((m) => m.key === k)));
          assert.ok(yes.size >= keys, `${where}: on with ${yes.size} keys`);
        }
      }
      // However it went, once things calm down the card is locked.
      w.bank.trouble.length = 0;
      await w.later(10 * 60_000, g);
      await w.settle(g);
      assert.equal(w.frozen(g), true, `seed ${seed}: left on`);
    }
    assert.ok(timesOn >= 10, `the card was on only ${timesOn} times, so this proved little`);
  });
}
