import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clean, words } from '../public/shared/words.js';
import { randomId } from '../src/keys.ts';
import { Person, world } from './helpers.ts';

test('the opener lets the second person in, and from then on it takes two', async () => {
  const w = await world();
  const ada = new Person('Ada');
  const bola = new Person('Bola');
  const chidi = new Person('Chidi');
  const g = await w.open(ada);
  await w.letIn(g, bola, ada);
  assert.equal((await w.see(g, bola)).members.length, 2);
  const { request } = await w.knock(g, chidi);
  const who = { id: request, name: 'Chidi', key: chidi.key };
  await w.answerDoor(g, ada, who);
  assert.equal((await w.see(g, chidi)).waiting.state, 'asking');
  await w.answerDoor(g, bola, who);
  assert.deepEqual((await w.see(g, chidi)).members[2].letInBy, ['Ada', 'Bola']);
});

test('one person can’t let in their own second phone and approve themselves', async () => {
  const w = await world();
  const { g, ada } = await w.ready();
  const fake = new Person('Zed');
  const { request } = await w.knock(g, fake);
  await w.answerDoor(g, ada, { id: request, name: 'Zed', key: fake.key });
  const { buy } = await w.askFor(g, ada);
  assert.equal((await w.answer(g, fake, buy)).status, 403);
  await w.settle(g);
  assert.equal(w.frozen(g), true);
});

test('someone at the door sees the name of the group and nothing else', async () => {
  const w = await world();
  const { g } = await w.ready();
  const eve = new Person('Eve');
  await w.knock(g, eve);
  const v = await w.see(g, eve);
  assert.deepEqual(Object.keys(v).sort(), ['door', 'rev', 'waiting']);
  assert.deepEqual(Object.keys(v.door).sort(), ['id', 'keys', 'name', 'openedBy', 'people']);
  for (const path of ['book', 'card']) assert.equal((await w.call(eve, 'GET', `/api/groups/${g.id}/${path}`)).status, 403);
  assert.equal((await w.call(eve, 'POST', `/api/groups/${g.id}/money`, { cents: 1000 })).status, 403);
});

test('names can’t be doubled, even with other capitals or hidden characters', async () => {
  const w = await world();
  const { g } = await w.ready();
  for (const name of ['ada', 'ADA', 'A\u200bda', ' Ada ', '\uff21da']) {
    const who = new Person(name);
    const request = randomId();
    const sig = who.sign(words.join(g, clean(name, 24), request));
    const r = await w.call(null, 'POST', `/api/groups/${g.id}/join`, { key: who.key, name, request, sig });
    assert.equal(r.body.error.code, 'name_taken', JSON.stringify(name));
  }
});

test('a name can’t smuggle a new line into what people sign', async () => {
  const w = await world();
  const { g, ada } = await w.ready();
  const buy = { id: randomId(), what: 'Milk\nUp to: $1.00', where: 'shop', cents: 4000, byName: 'Ada' };
  const flat = { ...buy, what: 'Milk Up to: $1.00' };
  assert.equal((await w.call(ada, 'POST', `/api/groups/${g.id}/ask`, { request: buy.id, ...buy, sig: ada.sign(words.ask(g, buy)) })).status, 403);
  assert.equal((await w.call(ada, 'POST', `/api/groups/${g.id}/ask`, { request: buy.id, ...buy, sig: ada.sign(words.ask(g, flat)) })).status, 201);
});

test('enough people saying no settles it; a no can turn into a yes', async () => {
  const w = await world();
  const { g, ada, bola } = await w.ready();
  const chidi = new Person('Chidi');
  await w.letIn(g, chidi, ada, bola);
  const one = await w.askFor(g, ada);
  await w.answer(g, bola, one.buy, false);
  assert.equal((await w.see(g, ada)).requests[0].state, 'asking');
  await w.answer(g, bola, one.buy, true);
  assert.equal((await w.see(g, ada)).requests[0].no.length, 0);
  await w.call(ada, 'POST', `/api/groups/${g.id}/withdraw`, { request: one.buy.id, sig: ada.sign(words.withdraw(g, one.buy.id)) });
  const two = await w.askFor(g, ada);
  await w.answer(g, bola, two.buy, false);
  await w.answer(g, chidi, two.buy, false);
  assert.equal((await w.see(g, ada)).recent[0].result, 'refused');
});

test('taking someone out needs the others, never leaves too few, and takes their yes away', async () => {
  const w = await world();
  const { g, ada, bola } = await w.ready();
  const remove = async (asker: Person, target: Person) => {
    const request = randomId();
    const who = { id: request, name: target.name, key: target.key };
    return { who, ...(await w.call(asker, 'POST', `/api/groups/${g.id}/remove`, { request, target: target.key, sig: asker.sign(words.askRemove(g, who)) })) };
  };
  assert.equal((await remove(ada, bola)).body.error.code, 'too_few');
  const chidi = new Person('Chidi');
  await w.letIn(g, chidi, ada, bola);
  const { buy } = await w.askFor(g, ada);
  await w.later(60_000);
  await w.answer(g, chidi, buy);
  assert.equal((await w.see(g, ada)).requests[0].state, 'ready');
  const out = await remove(ada, chidi);
  assert.equal((await w.answerDoor(g, chidi, out.who, false, 'remove')).body.error.code, 'about_you');
  await w.answerDoor(g, bola, out.who, true, 'remove');
  assert.equal((await w.see(g, ada)).requests[0].state, 'asking');
  assert.equal((await w.see(g, chidi)).waiting.result, 'removed');
  assert.equal((await w.call(chidi, 'GET', `/api/groups/${g.id}/book`)).status, 403);
});

test('taking out the buyer while the card is on locks it', async () => {
  const w = await world();
  const { g, ada, bola } = await w.ready();
  const chidi = new Person('Chidi');
  await w.letIn(g, chidi, ada, bola);
  const { buy } = await w.askFor(g, chidi);
  await w.see(g, chidi);
  await w.answer(g, ada, buy);
  await w.settle(g);
  assert.equal(w.frozen(g), false);
  const request = randomId();
  const who = { id: request, name: 'Chidi', key: chidi.key };
  await w.call(ada, 'POST', `/api/groups/${g.id}/remove`, { request, target: chidi.key, sig: ada.sign(words.askRemove(g, who)) });
  await w.answerDoor(g, bola, who, true, 'remove');
  await w.settle(g);
  assert.equal(w.frozen(g), true);
});

test('unanswered requests lapse', async () => {
  const w = await world();
  const { g, ada, bola } = await w.ready();
  const { buy } = await w.askFor(g, ada);
  await w.later(24 * 3600_000, g);
  assert.equal((await w.see(g, ada)).recent[0].result, 'expired');
  assert.equal((await w.answer(g, bola, buy)).body.error.code, 'settled');
});

test('a signature only fits its own words, group and key', async () => {
  const w = await world();
  const { g, ada, bola } = await w.ready();
  const { buy } = await w.askFor(g, ada);
  const send = (sig: string, yes = true) => w.call(bola, 'POST', `/api/groups/${g.id}/answer`, { request: buy.id, yes, sig });
  assert.equal((await send(bola.sign(words.answerBuy(g, buy, false)))).body.error.code, 'bad_signature');
  assert.equal((await send(bola.sign(words.answerBuy(g, { ...buy, cents: 100 }, true)))).body.error.code, 'bad_signature');
  assert.equal((await send(bola.sign(words.answerBuy({ ...g, id: 'x' }, buy, true)))).body.error.code, 'bad_signature');
  assert.equal((await send(ada.sign(words.answerBuy(g, buy, true)))).body.error.code, 'bad_signature');
  assert.equal((await send('nonsense')).body.error.code, 'bad_signature');
  assert.equal((await send(bola.sign(words.answerBuy(g, buy, true)))).status, 200);
});

test('a session from one group is no use in another', async () => {
  const w = await world();
  const { g, ada } = await w.ready();
  const other = await w.open(new Person('Dayo'), 'Other');
  assert.equal((await w.call(ada, 'GET', `/api/groups/${other.id}`)).body.door.name, 'Other');
  assert.equal((await w.call(ada, 'GET', `/api/groups/${other.id}/book`)).status, 403);
  assert.ok(g);
});
